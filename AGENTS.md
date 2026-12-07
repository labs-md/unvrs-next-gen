# Agent guide

Instructions for coding agents working in this repository.

UNVRS is the context fabric: boot, recall, capture, resolve and push. It is the default context driver for Singularity and can be used on its own. Read [README.md](README.md) before changing anything.

## Rules

- This is a public repository. Never commit secrets, credentials, private hostnames, IP addresses, server paths, personal data, client data or internal notes. `scripts/check-public.sh` must pass before every commit.
- Keep dependencies minimal. A pull request that adds a dependency explains why it is needed and what it costs.
- The context contract is defined by Singularity's kernel. Changes to the contract start there.
- Every implementation issue states an end-to-end verification: the exact commands that prove the change works from the outside.
- Write in plain English. Short sentences. No marketing language.
