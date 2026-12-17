# Terminal macros

A macro contains text, optional Enter actions and delays. It can send commands to one connected terminal that you choose. The [sample JSON download](https://github.com/hackit90/alpty/releases/download/v0.6.0/Alpine-Ty-0.6.0-macros.json) and [sample MobaXterm file](examples/Workspace.mxtmacros) contain the same two examples. One runs `pwd`. The other types a greeting without pressing Enter.

![Macro library with sample entries](images/macros.png)

## Record and edit

1. Open a local or remote terminal. Start **Record macro** in the tab bar with **⌘⇧G** on macOS or **Ctrl+Shift+G** on Windows.
2. Use the visible **Macro command** field. **Send & record** submits one line to the terminal with Enter. Only acknowledged submissions from this field enter the draft. Ordinary typing in the terminal, password dialogs and other apps stays outside it.
3. Choose **Pause** before responding to interactive prompts. Enter secrets directly in the appropriate protected prompt. **Resume** starts the next step with no delay. The recorder measures elapsed time between submissions and caps each interval at one minute.
4. **Stop recording** opens the draft. Name it and edit, reorder or remove steps. Clear **Enter** on steps that should type only. Review the text before choosing **Save macro**. An interrupted write can have reached the device even if it was never acknowledged. Check the terminal before retrying.

**Macros** also offers **New macro** for preparing a sequence without sending it anywhere. Saved definitions are unencrypted, outside the vault, in `macros.json` in the application data directory. An explicit export produces a portable JSON file without session identifiers. Use a new filename. The destination must support hard links.

## Bring in macros

Open **Macros** with **⌘⇧Y** or **Ctrl+Shift+Y**. Drop one file onto the library or choose **Import macros**. Expand the entries to inspect every step, select the ones to keep and confirm the import. Existing names are preserved. Duplicates receive numbered suffixes. Importing does not execute commands or send data to a cloud service.

- **MobaXterm** imports the `[Macros]` section of `.mxtmacros` or `.ini` files, up to 4 MiB. Use UTF-8, or UTF-16 with a byte order mark. A dedicated macro export avoids including other application settings.
- The reader supports the printable `258` character records in [public file examples](https://github.com/duchenpaul/MobaXterm_Macro_Convertor/blob/master/MobaXterm%20Macros.mxtmacros), plus `SPACE`, `PIPE`, `EQUAL`, `RETURN` and millisecond delays in `0:0:0:SLEEPEQUAL…` records. A character code must agree with its label. Unsupported keys, plugin commands and malformed steps disable the whole affected macro. Other supported macros in that file remain available.
- **Alpine Ty JSON** accepts the versioned format below, up to 24 MiB. Unknown fields, control characters and hidden Unicode formatting marks are rejected. The local library holds up to 256 macros and 4 MiB of command text. Each macro allows 1–256 steps, up to 4 KiB of UTF-8 text per step and 64 KiB in total. Set each pre-step wait to 0–60,000 ms, with at most 10 minutes of delays per macro.

```json
{
  "format": "alpine-ty/macros",
  "version": 1,
  "macros": [
    {
      "name": "Show working directory",
      "steps": [{ "delayMs": 0, "text": "pwd", "enter": true }]
    }
  ]
}
```

## Review and run

Select the terminal in **Macros**, choose **Run** and verify the destination and each step. Use a fresh shell prompt with an empty command line. The default **Confirm each step** mode ignores delays and waits for you to send each step. Disabling it allows timed playback. Timed mode waits for the transport to accept input. The next step may arrive while the previous command is still running. Use step mode for interactive commands.

**Stop** or **Esc** cancels pending steps. Playback also stops on a tab or window focus change or on disconnect. Reconnecting never resumes a macro. Data the operating system or remote host already accepted cannot be recalled. A macro can change remote files and system state. Check imported commands just as you would before entering them yourself.
