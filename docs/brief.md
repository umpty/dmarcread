# Brief

| Field | Value |
|---|---|
| Size | tool |
| Blueprint | [site.md](https://github.com/umpty/handbook/blob/main/blueprints/site.md) and [web-app.md](https://github.com/umpty/handbook/blob/main/blueprints/web-app.md), without a server |
| Stack | web |
| Owner | ssl |

## Problem

Somebody who sends mail for a domain has a folder of DMARC reports, the attachments that receivers mail every day, and one question: may the policy go to `p=reject`? Answering it means reading hundreds of zipped and gzipped XML files, adding up the messages per sender, telling "passed for somebody" from "aligned with my domain", and knowing when the reports cover too little to say yes. The tools that read reports are made for a server that collects them from a mailbox, and show the result in a dashboard that needs a database. The ones that run in a browser read one file at a time.

## Users

Administrators, developers and small companies with one technical person who run a domain of their own or of a customer. They can save mail attachments into a folder and change a DNS record. They know that DMARC exists and do not know what alignment is, which is the reason for the page.

## Prior art

Run on 2026-12-29 in a container without access to anything of ours, on reports that were made for this project from invented domains and addresses of the documentation ranges, and on the five reports of its test data of other origin. Only the first was run. The others were read.

| Tool | Used or read | Gets right | Gets wrong | We take |
|---|---|---|---|---|
| parsedmarc 11.3.0, Python | Used: five reports in, JSON and CSV out | The reference. Every format, RFC 9990 too, an empty reason, an invalid byte. Its CSV is the second source of truth for the numbers here | It gives one row per record and no answer. Seeing the result needs Elasticsearch, OpenSearch or Splunk. It never says whether the reports are enough | Its columns, and its numbers to compare against |
| parse-dmarc 1.8.0, Go | Read | One program, SQLite and a page | Needs a mailbox over IMAP or a Maildir. No names for senders | Nothing |
| dmarc-srg 2.3, PHP | Read | A page on an ordinary host | PHP and MySQL | Nothing |
| dmarc-report-viewer, browser | Read | Nothing leaves the machine | One unpacked XML at a time | The idea of a page that never sends anything |
| Services that read reports | Read from their manuals | Everything explained | Paid above a small number of messages, and they see who mails for you | Nothing |

None of them takes a folder as it is, with zip files, gzip files and mails, and says per sender whether it aligns, and whether the reports are enough to trust the answer.

## What makes this one worth using

1. **An answer built from the senders.** The first line counts the messages that would be refused. Each sender with refused mail is yours or not, and the user says which. A yes also needs the reports to cover 14 days without a long gap, 100 messages (or 60 days), two receivers and every file read, and it never comes without naming the senders that were ticked as not yours. A file that could not be read, is cut off or is a double is named, and every reason ends in a step.
2. **Aligned, not passed.** The result that counts is what the receiver decided (`policy_evaluated`). A pass for another domain is shown as what it is, with what to ask of the sender.
3. **Nothing leaves the machine.** The page has no way to connect anywhere (`connect-src 'none'`), and a folder is read in a worker of the browser.

## Stack

`web`: the page runs in the browser, needs no server and no secret, and a folder of files is what the browser can give it. The one dependency is postal-mime (MIT-0) for mail files. Zip and gzip are read with the browser (`DecompressionStream`) and a reader of the zip directory of our own, XML with a small reader of our own, because a worker has no `DOMParser` and the reader must refuse entities by itself. Ruled out: fflate for zip, because `DecompressionStream('deflate-raw')` with a limit on the size of the output does the same without a dependency.

## Scope

- A folder or files: `.xml`, `.xml.gz`, `.zip`, mails (`.eml`), by their first bytes, nested up to six levels, zip inside zip not opened.
- Both XML formats: RFC 7489 and the older drafts, and RFC 9990 with its name space.
- Per domain: the answer, the senders, the days, the addresses, the records, the reports and the files, and CSV of each table.
- Doubles by organisation, report id and domain.
- Limits that cut a hostile file off, each one named when it cuts: 50 MiB per file, 64 MiB unpacked per file, 4 GiB unpacked in all, 250,000 rows per report, 1,000,000 different records, 1,000 files per zip, 50 attachments per mail, 20,000 files.

## Non goals

- Mailboxes, storage, alerts, looking up addresses or names on the internet, TLS reports and failure reports.
- Judging whether a sender is yours. The page says what it saw and asks.
- Checking a DMARC record or DNS. That is [mailwhy](https://github.com/umpty/mailwhy).
- Reading Outlook `.msg` files, zip64 and encrypted zip files. They are named.

## Updates

A reload is the update. Nothing is stored in the browser. The release is a copy of the site for people who host it themselves.

## Budgets

| Budget | Target | Measured by |
|---|---|---|
| Site size | at most 100 kB compressed | `make lint` |
| 5,000 reports of 100 rows | an answer in about a minute | the measurement of the reviewer in the README (WebKit 62 s, the others 13 s) |
| One report of 100,000 rows | an answer in under a minute | the same |
| Memory | one report at a time, aggregated per record, at most 1,000,000 records | the limits above |

## Entry points

| Entry | Defended against |
|---|---|
| Files and folders that the user picks or drops | Size, count, depth and names: the limits above. Names and every value from a report are written out with `<U+....>` for control, invisible and reordering characters and are only ever put in the page as text |
| Zip files | The directory is walked, sizes and checksums of each file are checked, the output is limited while it is made, zip64, encryption and zip in zip are refused |
| Gzip | The output is limited while it is made, damaged and cut off data is refused |
| Mail | postal-mime with limits on nesting, parts and headers, attachments counted |
| XML | Own reader: no entity is expanded, a document type that declares one is refused, depth is limited, a document that does not end is refused, values are cut to 512 characters |
| CSV that is saved | A cell that a spreadsheet would run as a formula starts with an apostrophe |
| The page | `connect-src 'none'`, trusted types, no inline script, no third party |

## Deviations

- The design follows the Hallmark skill for an app screen with the theme Furrow (paper, ink rules, one tangerine signal, moulded keys) and system fonts, because the handbook asks for fonts that are part of the site and none of the theme's fonts is. Its Floor was checked with `sloplint`, which fails on the missing stamp comment in the CSS: the handbook allows no comments in static files, so that one finding stays.
- `.github/browser.ts` and the rules of biome forbid classes that code makes, so the page uses `data-part` for them.

## Done

- 14 days without a gap, 100 messages and two receivers are needed for a yes, and each of these is a test.
- Every file that was not counted is named with the reason, also when the answer is yes.
- A file twice is counted once, also zipped and in a mail.
- Hostile files of each kind of the table above are refused within their limit, and the page keeps working.
- Nothing is sent: tested in Chromium, Firefox and WebKit.
- `make check` passes, also on a clean machine of GitHub.
