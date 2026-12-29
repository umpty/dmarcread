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
2 senders with refused mail need your decision
720 of 4,788 messages in these reports would be refused
The reports run from 1 to 24 November 2026: 72 reports from 3 receivers, 4,788 messages

provider.test    504 messages in the period, 504 would be refused (100 %)
  From 2026-11-01 to 2026-11-24. From example.com; signed by provider.test; envelope example.com
  Mail signed as provider.test, not as example.com.
  If it is your service, let it sign with example.com. If it is a mailing list or forwarder, p=reject refuses it. If it is somebody else, refusing is what you want.
  Is provider.test yours?  ( ) Repaired, passing since 2026-11-25  ( ) Not mine  ( ) Still to do

mail.example.com    3,708 messages in the period, passes
```

The question is the heading of the page and the answer follows it. Every sender with refused mail in all the reports that were loaded stands in the list, with the number, the first and last date and the stream (From domain, signing domain, envelope domain). You decide for each: "Repaired", "Not mine" or "Still to do". The page offers a date for "Repaired" only as proof: everything of that sender failed before and everything passed after, from the same address and with the same From domain. When other mail from the same address passes in the period in which some failed, the reports cannot tell whether the failing kind was sent again, and the page says so: "Other mail from here passes. These N messages did not: what were they?", with the days. The choices are then "Repaired, I tested it", which the answer names as your own statement, and "Not repaired or not sure". Without such mail the key says "Repaired, not seen yet", and the answer is "Wait for the next reports", never "Ready". The page never concludes by itself that a sender is repaired. Many small networks that never pass and send little are one decision, and networks that each send one short burst are one more, never together with a sender that signs with or sends from your domain, has the envelope of a subdomain of it, passed even once, or sent a few days with many messages. Every sender shows every address it holds, with the numbers, in a list that scrolls. Under the senders come the questions about mail that is sent rarely, the doubts with a step each, and one section "Evidence" with the tables per day, per address, the records as reported and the reports with who sent each, and every file with what became of it. The list of files stays closed when all files were read. Each table can be saved as CSV.

### What it says

The answer is built from the senders and is one of these:

| Answer | Means |
|---|---|
| Not enough evidence yet | The reports are not enough. Every reason ends in one step: choose a longer period, add reports, repair a file, or for a very small domain how long to go on and what test mail to send |
| Senders need your decision | Some sender has refused mail and you have not decided about it |
| Senders of yours would be refused | You said "Still to do". Repair them first |
| Wait for the next reports | You said "Repaired" for a sender of which no mail has passed since its last failure |
| One question left | The list of mail that is sent rarely is not ticked |
| Ready for p=reject, if the senders you marked are repaired, tested or not yours | Everything is decided. The answer names how many senders you marked, and the first line still counts their mail |

It never says a plain "ready". A sender that is under your own domain, has some mail that passes, sends from an address that also has mail that passes, or carries a failed signature of your domain, asks a second time before "Not mine" counts.

The period only chooses what is counted in the figure. It is the last 30 days of the reports by default, and you can choose 14, 60, 90 days or all reports. A sender that fails outside the period stays in the list and is marked with its dates, and the first line says how many messages are outside.

The minimum evidence is: 14 days of reports, 100 messages of yours that pass (30 when the reports cover 60 days), two receivers that reported on at least half of the days that have reports, no stretch without any report longer than three days or twice the usual distance between reports (receivers send nothing for days without mail, so weekends and a holiday are no gap), no unread file, and a newest report of at most 14 days old.

Fourteen days do not show mail that is sent monthly or yearly. The page asks you to think of invoices, newsletters, yearly mail and programs of others that send as you, and says from when to when the reports run. A yes needs all four ticked.

Mail that a receiver explains with `mailing_list` or `trusted_forwarder` is counted apart but is still mail that p=reject refuses. `local_policy` is failing mail. A report with the same id as another but other contents counts as a report of its own and is named in the doubts. An alignment field that a report does not state says nothing: reports are left out of the figure only when most receivers state another alignment, and their failing senders stay in the list. A report dated more than two days ahead is refused by name. `pct` below 100 and `sp` are named in the answer.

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

Seconds from choosing the folder to the answer, for one gzip file of 100,000 rows (48 MB unpacked, one tenth of its mail failing from different addresses), measured on 2026-12-29 on the machine of the developer at a load of 38, so a quiet machine is faster:

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| 100,000 rows | 9.3 | 5.9 | 4.2 |

The analysis alone takes under half a second for 100,000 records, and a test proves that its time grows with the number of records and not with the square of it. The time of 5,000 files was measured before the lists of addresses were added and has not been measured again.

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
