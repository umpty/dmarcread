<img src=".github/logo.svg" width="72" height="72" alt="">

# dmarcread

Reads a folder of DMARC reports in the browser and says whether you may go to p=reject.

Not released yet.

## Install and update

Open <https://umpty.github.io/dmarcread/>. A reload is the update.

To host it yourself, unpack `dmarcread-v<version>.tar.gz` from the [latest release](https://github.com/umpty/dmarcread/releases/latest) and serve the directory in it with any web server. Replace the directory to update.

## Usage

Type a name. The page greets it, and remembers it in the browser.

## Development

```sh
make setup
make dev
make check
```

Vite builds the site. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
