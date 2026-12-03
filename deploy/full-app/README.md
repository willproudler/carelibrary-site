# Full CARE application for a private web pilot

The website serves its canonical book, chapter and reading pages. “Open in CARE” hands the published identity to the same Python application used on the Mac. Each pilot reader has a dedicated host, login, process and data volume. The prepared collection is selected from the site's SEO manifest and uses its saved edition IDs.

## Build from the CARE workspace

Run the existing production-site build first. From the website checkout, use the desktop Python environment to build an **empty, private directory** outside the website document root.

```sh
python tools/build_full_app.py /path/to/care_machine /path/to/approved-seed.carelibrary /path/to/new-private-build
```

The builder checks the book set and the registered source and sheet IDs, uses the desktop software allowlist, and takes cover images from the published website. The reading transfer includes historical book records. Keep the generated context private and review the seed's contents before broad distribution.

## Start one reader instance

Use a dedicated Linux host with Docker Compose, open ports 80 and 443 and point the reader's DNS name there. In the generated directory, set the following values in a protected Compose environment file.

| Variable | Value |
| --- | --- |
| `CARE_READER_HOST` | DNS hostname assigned to this one reader |
| `CARE_READER_LOGIN` | Login name given to the reader |
| `CARE_READER_PASSWORD_HASH` | Reader's bcrypt hash from `caddy hash-password` |
| `CARE_GATEWAY_TOKEN` | A fresh 32-byte random value encoded as hex |

Single-quote the bcrypt hash in the Compose environment file to preserve its dollar signs. Start the instance with `docker compose up --build -d`. Caddy terminates HTTPS, authenticates the reader and forwards to the workspace over loopback. Keep each reader's environment file, credentials and named volume distinct. Back up the reader volume. The worker installs the seed once and preserves writing and comments on restart. A changed seed requires a migration to a fresh volume. Routine application rebuilds can use the same seed.

Set `CARE_READER_WORKSPACES` in the website service environment to a JSON object mapping each invited account email to its assigned HTTPS origin. Restart the website service to load assignments. Existing beta access checks run before the handoff. An assigned reader signs in to their dedicated instance on first visit. Unassigned visitors continue to use the existing site. Existing website Studio documents retain their original document links and storage.

To verify the pilot in a browser, start from a published chapter page, follow **Open in CARE**, open an axiom, post a comment, switch axioms and return. Repeat after restarting the worker. Check with another reader's credentials and volume before adding a second participant. Anonymous reader provisioning and migration of existing website drafts are further release work.
