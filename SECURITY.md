# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | yes       |

Only the latest minor line is maintained; fix releases land on `main` and are
listed in [CHANGELOG.md](CHANGELOG.md).

## Reporting a vulnerability

Please report vulnerabilities privately through the repository's security
advisories if enabled, otherwise open an issue that does not contain exploit
details. Do not file public issues with working reproduction steps for an
unfixed vulnerability.

## Scope of this server

The server runs exactly one external program: the Hermes CLI, via
`child_process.execFile` without a shell, and only the kanban/session
subcommands named in the tool reference. Before any call, profile names, task
ids, session ids and free text are checked against strict patterns and length
caps, so values starting with `-` never reach Hermes as options. The child
process receives only `PATH`, `HOME` and — when explicitly configured —
`HERMES_HOME`. Session stores are opened read-only. There is no shell
involved anywhere, so shell metacharacters in arguments carry no meaning.
