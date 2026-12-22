# Terminal macros

A macro sends text and optional Enter keystrokes to one terminal or [a group of two to eight](#run-on-several-terminals). Add delays or wait for specific output before sending the next step.

The [sample JSON download](https://github.com/hackit90/alpty/releases/download/v0.8.0/Alpine-Ty-0.8.0-macros.json) and [sample MobaXterm file](examples/Workspace.mxtmacros) contain the same two examples. One runs `pwd`. The other types a greeting without pressing Enter.

![Macro library with sample entries](images/macros.png)

## Record and edit

1. Open a local or remote terminal. Start **Record macro** in the tab bar with **⌘⇧G** on macOS or **Ctrl+Shift+G** on Windows.
2. Use the visible **Macro command** field. **Send & record** submits one line to the terminal with Enter. Only acknowledged submissions from this field enter the draft. Ordinary typing in the terminal, password dialogs and other apps stays outside it.
3. Choose **Pause** before responding to interactive prompts. Enter secrets directly in the appropriate protected prompt. **Resume** starts the next step with no delay. The recorder measures elapsed time between submissions and caps each interval at one minute.
4. **Stop recording** opens the draft. Name it and edit, reorder or remove steps. Clear **Enter** on steps that should type only. Review the text before choosing **Save macro**. An interrupted write can have reached the device even if it was never acknowledged. Check the terminal before retrying.

**Macros** also offers **New macro** for preparing a sequence without sending it anywhere. Saved definitions are unencrypted, outside the vault, in `macros.json` in the application data directory. An explicit export produces a portable JSON file without session identifiers. Use a new filename. The destination must support hard links.

**Duplicate macro** opens an independent draft with a new name. Save the draft to add it to your library. The original stays unchanged.

Use **Insert macro steps** to append an independent copy of another saved sequence. Its delays, Enter flags, parameters and output checks remain editable. If the combined steps exceed a limit, the draft stays unchanged. A later change to the source macro has no effect on the copy.

## Run on several terminals

1. Open **Macros** and choose **Run on multiple terminals** beside a macro. **Visible** selects connected terminals in the current layout. **All** also includes background terminals. File-only sessions, desktops and offline tabs are excluded.
2. Fill any parameters once. Verify the exact destinations, routes, expanded steps and Enter actions. Each destination should have a fresh, empty shell prompt. A reconnect invalidates the selection.
3. Keep **Confirm each step** enabled to send one step at a time. Each step goes to all chosen terminals in parallel. The following step waits for every transport acknowledgement and every requested output match. A delay alone does not wait for a prompt.
4. The numbers beside the terminals match the progress list. An error, disconnect, loss of window focus or **Esc** stops the group. The report shows completed steps and the last step for each destination. A delayed acknowledgement can mean an uncertain delivery. Click a still-connected destination to inspect it before considering another run.

Try [Host and folder](examples/Group-check.macros.json) on disposable shells. Choose the POSIX or PowerShell version for the whole group. The shell constructs the marker from separate pieces so that a plain echo of the command cannot satisfy the output check.

## Parameters and output checks

Type `%project%` in a snippet or macro step. Choose the destination and fill each distinct parameter once. Review the expanded text. For Windows environment variables, choose **Keep literal %names%**. Alpine Ty accepts up to 16 parameter names and 128 characters per value. Values allow ASCII letters, digits and `_ . / @ : + -` with no leading dash or spaces. Values go to the selected terminal and may appear in output or shell history. Keep secrets out of them.

**Insert snippet** copies one printable single-line snippet into the macro with Enter off. The step remains independent of the source snippet. To wait for output after sending input, use the timer icon and enter a literal such as `complete`. In Alpine Ty JSON the optional step field is `"waitFor": "complete"`. A macro may include 20 checks of up to 128 UTF-8 bytes each. Each checks fresh output for up to 30 seconds in both manual and timed mode. A timeout stops playback.

The match is exact and case-sensitive. Echoed commands may match. Control sequences can interrupt a visible word. A match does not establish that a command succeeded. Earlier app versions may reject files containing output checks.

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
