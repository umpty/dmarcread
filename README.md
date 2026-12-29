<img src=".github/logo.svg" width="72" height="72" alt="">

# dmarcread

Reads a folder of DMARC reports in the browser and says whether you may go to p=reject.

Not released yet.

## Install and update

Open <https://umpty.org/dmarcread/>. A reload is the update.

To host it yourself, unpack `dmarcread-v<version>.tar.gz` from the [latest release](https://github.com/umpty/dmarcread/releases/latest) and serve the directory in it with any web server. Replace the directory to update.

## Usage

Save the report mails of the last month or two into one folder, the attachments as they came: `.xml`, `.xml.gz`, `.zip`, or the mails themselves as `.eml` or a mailbox file (`.mbox`), also zipped or forwarded. Open the page, choose the folder or drop it on the page.

```
example.com
720 of 4,788 messages in these reports would be refused
2 senders with refused mail need your decision: yours or not
The reports run from 1 to 24 November 2026: 72 reports from 3 receivers, 4,788 messages

provider.test    504 messages, 100 % of its mail would be refused
  Mail signed as provider.test, not as example.com.
  If it is your service, let it sign with example.com. If it is a mailing list or forwarder, p=reject refuses it. If it is somebody else, refusing is what you want.
  Is provider.test yours?  ( ) Mine  ( ) Not mine

203.0.113.0/24, unknown    216 messages, 100 % of its mail would be refused
  Nothing passes for mail from 203.0.113.12 (27) and 9 more addresses.
  ...
mail.example.com    3,708 messages. Passes.
```

The first line always says how many messages in the reports would be refused under p=reject. Under it the page says what is missing, as one question at a time. For every sender with refused mail you answer "Mine" or "Not mine". Under it come the questions about mail that is sent rarely, the tables per day, per address, the records as reported, the reports with who sent each, and every file with what became of it. The list of files stays closed when all files were read. Each table can be saved as CSV.

### What it says

The answer is built from the senders and is one of these:

| Answer | Means |
|---|---|
| Not enough evidence yet | The reports are not enough. Every reason ends in one step: choose a longer period, add reports of some days, repair a file, send yourself a test mail |
| Senders need your decision | Some sender has refused mail and you have not said whether it is yours |
| Senders of yours would be refused | You said so. Repair them first |
| One question left | The list of mail that is sent rarely is not ticked |
| Ready for p=reject, if the senders you ticked are not yours | Everything is answered. The answer names how many senders you ticked, and the first line still counts their mail |

It never says a plain "ready". A sender that is under your own domain, has some mail that passes, sends from an address that also has mail that passes, or carries a failed signature of your domain, asks a second time before "Not mine" counts.

The minimum evidence is: 14 days of reports without a gap of more than three days (receivers send nothing for days without mail), 100 messages (30 when the reports cover 60 days), two receivers that reported on at least half of the period, no unread file, and a newest report of at most 14 days old. The period is the last 30 days of the reports by default, so an old file or a sender that was repaired since does not block. Choose 14, 30, 60, 90 days or all reports.

Fourteen days do not show mail that is sent monthly or yearly. The page asks you to think of invoices, newsletters, yearly mail and programs of others that send as you, and says from when to when the reports run. A yes needs all four ticked.

Mail that a receiver explains with `mailing_list` or `trusted_forwarder` is counted apart but is still mail that p=reject refuses. `local_policy` is failing mail. A report with the same id as another but other contents counts as a report of its own and is named, and the answer says it has doubts. When alignment became stricter during the period, only the reports under the present setting count. `pct` below 100 and `sp` are named in the answer.

### What it cannot know

- Receivers that send no reports.
- Mail that is sent less often than the period covers, such as once a year.
- Whether a report is true. A report is what a receiver says. The page shows who sent each report and from which file, and never lets one report decide.

### What to know

- It reads files, and sends nothing. The page has `connect-src 'none'` in its policy, so the browser refuses every connection from it, and it has no server, no storage and no third party. Tested in Chromium, Firefox and WebKit.
- A file that cannot be read, is cut off, is encrypted, is too large or is a double is named in the table of files, with the reason. Files that are not reports (a PDF, a picture, a TLS report) are named as left out. A file whose name says it is a report and that is not one, is counted as not read.
- A report that arrives twice, in a zip file, in a mail or under another name, with the same contents, is counted once.
- Reports come from strangers. Files are limited to 50 MiB, a file unpacks to at most 64 MiB, all files together to at most 4 GiB, a report has at most 250,000 rows, and all reports together at most 1,000,000 different records. A zip file has at most 1,000 files, a mail 50 attachments, and a drop 20,000 files. A zip file inside a zip file is not opened. Files that go past a limit are named and stop a yes.
- Names, organisations and every other value from a report are put on the page as text. Control characters, line breaks and characters that hide or reorder text are shown as `<U+202E>`. Text over 80 characters is cut with the whole in a tooltip. In a CSV a cell that a spreadsheet would run as a formula starts with an apostrophe.
- XML is read by a reader of its own. It expands no entity, refuses a document type that declares one, and refuses a document that is cut off. Both formats are read, the one of RFC 7489 and the one of RFC 9990, with or without its name space. The result that counts is the one that the receiver decided (`policy_evaluated`). A pass of DKIM or SPF for another domain is shown, and is not alignment.
- The day of a report is the day of the middle of its period, in UTC. A report of more than two days is named, because its days are rough.
- Addresses of people can be in the reports of somebody who runs a mail server of their own. They stay in the page and in the CSV that you save.
- Not read: TLS reports and failure reports, Outlook `.msg` files, zip64 and encrypted zip files. A mailbox file is read when it is `mbox`.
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
