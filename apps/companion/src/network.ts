import { networkInterfaces } from "node:os";
import QRCode from "qrcode";

export const DEFAULT_COMPANION_PORT = 45433;

function ipv4(address: string): number[] | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : undefined;
}

type Kind = "lan" | "tailnet" | "loopback" | "link-local";

function kind(address: string): Kind | undefined {
  const plain = address.toLowerCase().startsWith("::ffff:") ? address.slice(7) : address;
  const v4 = ipv4(plain);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "lan";
    if (a === 100 && b >= 64 && b <= 127) return "tailnet"; // carrier-grade NAT range, which Tailscale uses
    if (a === 127) return "loopback";
    if (a === 169 && b === 254) return "link-local";
    return undefined;
  }
  const v6 = plain.toLowerCase();
  if (v6 === "::1") return "loopback";
  if (/^f[cd][0-9a-f]{2}:/.test(v6)) return "lan"; // unique local addresses
  if (/^fe[89ab][0-9a-f]:/.test(v6)) return "link-local";
  return undefined;
}

/** Only machines on the same local network, a tailnet, or this machine may connect. Public addresses never can. */
export function isPrivateAddress(address: string): boolean {
  return kind(address) !== undefined;
}

/** Addresses a phone can use, local network first, then tailnet. At most four, so the QR code stays scannable. */
export function advertisedUrls(port: number): string[] {
  const lan: string[] = [];
  const tailnet: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const found = kind(entry.address);
      if (found === "lan") lan.push(`http://${entry.address}:${port}`);
      if (found === "tailnet") tailnet.push(`http://${entry.address}:${port}`);
    }
  }
  return [...new Set([...lan, ...tailnet])].slice(0, 4);
}

/** This machine's Tailscale address, from Tailscale's own interface on Linux. */
export function tailscaleAddress(): string | undefined {
  return networkInterfaces().tailscale0?.find(({ family, address }) => family === "IPv4" && kind(address) === "tailnet")?.address;
}

export interface QrMatrix {
  size: number;
  /** Row by row, true for a dark module. */
  dark: boolean[];
}

export function qrMatrix(text: string): QrMatrix {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  return { size: modules.size, dark: Array.from(modules.data, (bit) => bit === 1) };
}

/** Two module rows per text line, with a quiet zone, for a QR code in a terminal. */
export function terminalQr({ size, dark }: QrMatrix): string {
  const quiet = 2;
  const at = (row: number, col: number) => row >= 0 && row < size && col >= 0 && col < size && dark[row * size + col]!;
  const lines: string[] = [];
  for (let row = -quiet; row < size + quiet; row += 2) {
    let line = "";
    for (let col = -quiet; col < size + quiet; col++) {
      const top = at(row, col), bottom = at(row + 1, col);
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
