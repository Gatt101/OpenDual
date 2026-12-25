import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { defineTool } from "@opendual/core/tools";
import { chatSearchQuerySchema, FOUND_CHATS, type FoundChat } from "@opendual/protocol";
import { z } from "zod";

const MAX_HITS = 10;
const SNIPPET_WORDS = 24;
const NEIGHBOURS = 3;
const MATCH_CHARS = 6_000;
const NEIGHBOUR_CHARS = 1_500;
/** The owner's list is narrow, so its snippets are short. */
const FOUND_WORDS = 12;
/** One "word" can be a whole pasted file. */
const FOUND_CHARS = 200;

type Row = Record<string, SQLOutputValue>;

export interface ChatHit {
  /** Pass this to `open` to read more around the match. */
  match: number;
  chat: string;
  date: string;
  role: "user" | "assistant";
  snippet: string;
}

export interface ChatExcerpt {
  chat: string;
  date: string;
  messages: Array<{ match?: true; role: "user" | "assistant"; date: string; text: string }>;
}

const dayOf = (at: unknown) => new Date(Number(at)).toISOString().slice(0, 10);
const titleOf = (body: unknown) => String((JSON.parse(String(body)) as { title?: unknown }).title ?? "");

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** Each word is quoted, so FTS5 syntax in the query is plain text, and matched as a prefix. */
const matchAll = (words: readonly string[]) => words.map((word) => `"${word}"*`).join(" ");
/** Without accents, as the index compares words. */
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");

/** Finds what the owner and one Dual said in that Dual's own chats. The index it reads is built by the chat search migration. */
export class ChatSearch {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Best matches first. `except` leaves out one run, so the request that started the search does not find itself. */
  search(scope: string, query: string, except?: string, limit = MAX_HITS): ChatHit[] {
    const words = wordsOf(query);
    if (words.length === 0) return [];
    return this.db.prepare(`
      SELECT m.id, m.role, m.created_at, c.body AS chat, snippet(chat_search, 0, '«', '»', '…', ${SNIPPET_WORDS}) AS snippet
      FROM chat_search
        JOIN messages m ON m.id = chat_search.message_id
        JOIN runs r ON r.id = m.run_id
        JOIN conversations c ON c.id = r.conversation_id
      WHERE chat_search MATCH ? AND c.counterpart_id = ? AND m.run_id IS NOT ?
      ORDER BY rank LIMIT ?
    `).all(matchAll(words), scope, except ?? null, Math.min(limit, MAX_HITS)).map((row: Row) => ({
      match: Number(row.id), chat: titleOf(row.chat), date: dayOf(row.created_at),
      role: row.role === "assistant" ? "assistant" : "user", snippet: String(row.snippet),
    }));
  }

  /** The owner's own search, over every bot's chats. Only the owner's route may use it: a tool must stay with `search` and its scope. */
  searchAll(query: string): FoundChat[] {
    const words = [...new Set(wordsOf(plain(query)))];
    if (words.length === 0) return [];
    const match = matchAll(words);
    // With max(), SQLite takes the other columns from that same row: the newest matching message of each chat.
    const said = new Map(this.db.prepare(`
      SELECT r.conversation_id AS id, max(m.id) AS message, m.created_at AS at, chat_search.rowid AS entry
      FROM chat_search
        JOIN messages m ON m.id = chat_search.message_id
        JOIN runs r ON r.id = m.run_id
      WHERE chat_search MATCH ? GROUP BY r.conversation_id ORDER BY message DESC LIMIT ${FOUND_CHATS}
    `).all(match).map((row: Row) => [String(row.id), row]));
    // ponytail: reads every title on each search; index them if someone has tens of thousands of chats.
    const chats = this.db.prepare(`
      SELECT id, counterpart_id, json_extract(body, '$.title') AS title, json_extract(body, '$.createdAt') AS at FROM conversations ORDER BY rowid DESC
    `).all();
    const titled = chats.filter(({ title }) => {
      const has = wordsOf(plain(String(title)));
      return words.every((word) => has.some((part) => part.startsWith(word)));
    });
    const byId = new Map(chats.map((chat) => [String(chat.id), chat]));
    // The cast matters: numbers arrive as floats, and FTS5 ignores a rowid that is not an integer.
    const snippet = this.db.prepare(`SELECT snippet(chat_search, 0, char(2), char(2), '…', ${FOUND_WORDS}) AS text FROM chat_search WHERE chat_search MATCH ? AND rowid = CAST(? AS INTEGER)`);
    return [...new Set([...titled.map(({ id }) => String(id)), ...said.keys()])].slice(0, FOUND_CHATS).map((id) => {
      const chat = byId.get(id)!;
      const hit = said.get(id);
      return {
        counterpartId: String(chat.counterpart_id), conversationId: id, title: String(chat.title), at: Number((hit ?? chat).at),
        snippet: hit ? String(snippet.get(match, hit.entry!)!.text).split("\u0002").map((part) => part.slice(0, FOUND_CHARS)) : [],
      };
    });
  }

  /** A match in full, with the searchable messages just before and after it, or undefined when this Dual has no such match. */
  open(scope: string, match: number): ChatExcerpt | undefined {
    const row = this.db.prepare(`
      SELECT s.conversation_id, s.run_order, s.message_id, c.body AS chat FROM searchable_messages s
        JOIN conversations c ON c.id = s.conversation_id
      WHERE s.message_id = ? AND c.counterpart_id = ?
    `).get(match, scope);
    if (!row) return undefined;
    const near = (compare: "<" | ">", order: "ASC" | "DESC") => this.db.prepare(`
      SELECT message_id, role, created_at, text FROM searchable_messages
      WHERE conversation_id = ? AND (run_order, message_id) ${compare} (?, ?) ORDER BY run_order ${order}, message_id ${order} LIMIT ${NEIGHBOURS}
    `).all(row.conversation_id!, row.run_order!, row.message_id!);
    const here = this.db.prepare("SELECT message_id, role, created_at, text FROM searchable_messages WHERE message_id = ?").all(match);
    const message = (entry: Row, chars: number, found?: true) => ({
      ...(found && { match: found }), role: entry.role === "assistant" ? "assistant" as const : "user" as const,
      date: dayOf(entry.created_at), text: String(entry.text).slice(0, chars),
    });
    return {
      chat: titleOf(row.chat), date: dayOf(here[0]!.created_at),
      messages: [
        ...near("<", "DESC").reverse().map((entry) => message(entry, NEIGHBOUR_CHARS)),
        ...here.map((entry) => message(entry, MATCH_CHARS, true)),
        ...near(">", "ASC").map((entry) => message(entry, NEIGHBOUR_CHARS)),
      ],
    };
  }
}

export function chatSearchTools(search: ChatSearch, scope: string) {
  return [
    defineTool({
      name: "search_chats", actionClass: "read",
      description: "Search your own earlier conversations with the owner, by keyword. Returns up to ten snippets with the chat title and date. "
        + "To read more of one, call again with its `match` number as `open`. Only text the owner wrote and your own replies are searched.",
      input: z.object({
        query: chatSearchQuerySchema.optional(),
        open: z.int().positive().optional(),
      }).refine((input) => (input.query === undefined) !== (input.open === undefined), "Give either query or open."),
      run: ({ query, open }, { signal, runId }) => {
        signal.throwIfAborted();
        if (open !== undefined) {
          const excerpt = search.open(scope, open);
          return excerpt ? JSON.stringify(excerpt) : "No earlier chat of yours has that match.";
        }
        const hits = search.search(scope, query!, runId);
        return hits.length ? JSON.stringify({ hits }) : "Nothing in your earlier chats matches.";
      },
    }),
  ];
}
