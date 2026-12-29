<img src=".github/logo.svg" width="72" height="72" alt="">

# dmarcread

Reads a folder of DMARC reports in the browser and says whether you may go to p=reject.

Not released yet.

## Install and update

Open <https://umpty.github.io/dmarcread/>. A reload is the update.

To host it yourself, unpack `dmarcread-v<version>.tar.gz` from the [latest release](https://github.com/umpty/dmarcread/releases/latest) and serve the directory in it with any web server. Replace the directory to update.

## Usage

Save the report mails of a few weeks into one folder, the attachments as they came: `.xml`, `.xml.gz`, `.zip`, or the mails themselves as `.eml`. Open the page, choose the folder or drop it on the page.

```
example.com   1 to 24 November 2026, 72 reports from 3 receivers, 4,788 messages
720 messages of 4,788 in these reports would be refused
  1 sender fails: provider.test

Sender                     Messages  Aligned
provider.test                   504      0 %  signs as provider.test: let it sign with example.com
203.0.113.0/24, unknown         216      0 %  10 addresses, 18 to 27 each, nothing passes: likely forged
mail.example.com              3,708    100 %
news.example.com                360    100 %
```

The page shows this as a heading with the reasons below it and a table of senders. Under it are tables per day, per address, the records as they were reported, the reports with who sent them, and every file with what became of it. Each table can be saved as CSV. A sender that fails and is not yours has a box to tick, and the answer follows.

### What it says

For now the page does not say "ready". The first line says how many of the messages in the reports would be refused under p=reject, and the table lists the senders that would be refused. Only you know which of them are yours. A tick on "Not mine" leaves a sender out of the reasons below it and the line at the top still counts it.

Under the line are the reasons that the reports are not enough yet. Each is a minimum of evidence and not a promise:

| Needed | Why |
|---|---|
| The reports cover at least 14 days, without a day that has no report | A shorter time shows too little. Mail that is sent monthly or yearly can still be missing from 14 days, and from 30 |
| At least 100 messages | A few messages say nothing |
| Two receivers that reported on at least half of the period | One report cannot decide, and anybody can send one |
| Every file that should hold a report could be read | A file that failed may be the one with the failure |
| The newest report is at most 14 days old | The answer is for today |

Mail that a receiver explains with `mailing_list`, `trusted_forwarder` or `local_policy` is counted apart.

### What it cannot know

- Receivers that send no reports.
- Mail that is sent less often than the period covers, such as once a year.
- Whether a report is true. A report is what a receiver says. The page shows who sent each report and from which file, and never lets one report decide.

### What to know

- It reads files, and sends nothing. The page has `connect-src 'none'` in its policy, so the browser refuses every connection from it, and it has no server, no storage and no third party. Tested in Chromium, Firefox and WebKit.
- A file that cannot be read, is cut off, is encrypted, is too large or is a double is named in the table of files, with the reason. Files that are not reports (a PDF, a picture, a TLS report) are named as left out. A file whose name says it is a report and that is not one, is counted as not read.
- A report that arrives twice, in a zip file, in a mail or under another name, is counted once. The key is the organisation, the report id and the domain. Another report with the same key and other content is named as such, and only the first of them is counted.
- Reports come from strangers. Files are limited to 50 MiB, a file unpacks to at most 64 MiB, all files together to at most 4 GiB, a report has at most 250,000 rows, and all reports together at most 1,000,000 different records. A zip file has at most 1,000 files, a mail 50 attachments, and a drop 20,000 files. A zip file inside a zip file is not opened. Files that go past a limit are named and stop a yes.
- Names, organisations and every other value from a report are put on the page as text. Control characters, line breaks and characters that hide or reorder text are shown as `<U+202E>`. Text over 80 characters is cut with the whole in a tooltip. In a CSV a cell that a spreadsheet would run as a formula starts with an apostrophe.
- XML is read by a reader of its own. It expands no entity, refuses a document type that declares one, and refuses a document that is cut off. Both formats are read, the one of RFC 7489 and the one of RFC 9990, with or without its name space. The result that counts is the one that the receiver decided (`policy_evaluated`). A pass of DKIM or SPF for another domain is shown, and is not alignment.
- The day of a report is the day of the middle of its period, in UTC. A report of more than two days is named, because its days are rough.
- Addresses of people can be in the reports of somebody who runs a mail server of their own. They stay in the page and in the CSV that you save.
- Not read: TLS reports and failure reports, Outlook `.msg` files, zip64 and encrypted zip files.
- It does not check DNS or your DMARC record. For one message and why it failed, see [mailwhy](https://github.com/umpty/mailwhy).

### Measured

Seconds from choosing the folder to the answer, for 5,000 gzip files of 100 rows each, and for one gzip file of 100,000 rows that is 48 MB when unpacked. Measured on 2026-12-29 on the machine of the developer, which was busy with other work (load 30 to 40), so a quiet machine is faster:

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| 5,000 files | 33 | 38 | 19 |
| 100,000 rows | 4.2 | 5.9 | 2.6 |

A run of the same files a few minutes earlier, at a higher load, took up to 56 and 24 seconds in Chromium.

The totals per address were compared with parsedmarc 11.3.0 (`node compare/compare.mjs`, needs Docker): 30 reports in three styles, 8 addresses, the same messages and the same aligned messages for each.

## Development

```sh
make setup
make dev
make check
```

Vite builds the site. See [CONTRIBUTING.md](CONTRIBUTING.md). `make check` needs Node 26.

## License

[MIT](LICENSE)
