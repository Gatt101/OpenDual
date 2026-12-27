# Code signing policy

A signature on the Windows installer shows that it was built from the code in this repository and that nobody changed it afterwards.

**The installer isn't signed yet.** We are applying to SignPath Foundation, which signs open-source projects for free. Once they accept OpenDual, this will apply to every new Windows release:

> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)

Windows will then show **SignPath Foundation** as the publisher. Until then it says "Unknown publisher", and [Install OpenDual on Windows](install.md#install) explains what to check.

## Who does what

- **Committer and reviewer:** [Gatt101](https://github.com/Gatt101). Changes from anyone else come in as pull requests, and are reviewed before they are merged.
- **Approver:** [Gatt101](https://github.com/Gatt101). Each release will be approved by hand before it is signed.

Everyone with one of these roles must use two-factor authentication on GitHub and SignPath.

## How a release is built

1. A version tag starts the [release workflow](../.github/workflows/release.yml) on GitHub's computers. It runs the tests first.
2. The workflow builds the installer from the code at that tag. Nothing built on someone's own computer goes into a release.
3. The result is a draft with a SHA-256 checksum. The approver checks it and publishes it.

Only OpenDual's own files will be signed with this certificate. The installer also contains open-source software made by others, such as Electron, which stays as its makers published it.

## Privacy policy

OpenDual has no account, no analytics and no tracking. We run no server that your chats, files or keys pass through, and we can't see them.

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. There is one exception: to check your spelling in a language that Windows doesn't cover, the app may download a word list from Google. What you type is not sent.

What you set up or ask for decides what is sent, and where:

| What you use | What is sent | Who gets it |
| --- | --- | --- |
| An AI model | Your messages, and what your bots read to answer you | The provider you chose, such as [Anthropic](https://www.anthropic.com/legal/privacy), [OpenAI](https://openai.com/policies/privacy-policy/) or [Google](https://policies.google.com/privacy). With a model on your own computer, nobody |
| Usage | Your key, to ask what is left | The same provider |
| Search by meaning (off until you set it up) | What your bots remember, and what is looked up in it | The service you name |
| Connected apps, such as Gmail | What your bots ask of the app | [Composio](https://composio.dev/privacy), and the app |
| Web search | The question | Your AI model's provider |
| Web pages and the bots' browser | Page requests, and what is typed there | The website. Words typed in the browser's address bar go to [DuckDuckGo](https://duckduckgo.com/privacy). The browser is the Brave, Chrome or Edge on your computer, which has its own privacy policy |
| Commands your Dual runs | Whatever the command sends | Whoever the command contacts |
| MCP servers and OpenMeet | What your bots send them | Whoever runs the server you added |
| A phone, another computer or your own server | Your chats and settings, encrypted | Your own devices. Some of these connections use [Tailscale](https://tailscale.com/privacy-policy), which you install yourself |

Each service has its own privacy policy. What you don't set up or ask for sends nothing.

GitHub hosts the downloads under [its own privacy policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). The website has [a separate one](https://opendual.app/privacy).

## Uninstall

In Windows, open **Settings → Apps → Installed apps**, find **OpenDual** and choose **Uninstall**. Your data stays until you [delete it too](install.md#uninstall).

## Report a problem

If a file that claims to be OpenDual looks wrong, or you find a security problem, email [contact@opendual.app](mailto:contact@opendual.app). Please don't post it in public first. You can also report a signed file to SignPath at [support@signpath.io](mailto:support@signpath.io).
