# UNVRS

**The context fabric.** UNVRS delivers the right context to the right person or agent at the right time, and takes their results back in, with the source and permission of every item.

It is the default context driver for [Singularity](https://github.com/labs-md/singularity-next-gen), where it runs through every layer of the stack. It is also designed to be used on its own, with any tool that needs context it does not own.

> **Status: design phase.** Nothing here is ready to run yet. We are building in the open.

## The problem

Every tool and every agent session starts cold. The reason behind a decision, the rules of a space and the work already done live somewhere else, or nowhere. People repeat themselves, and agents act on half the picture.

## What UNVRS does

| Operation | What it does |
|---|---|
| Boot | When a person or an agent starts work, deliver a card: who they are, who they act for, which space they are in, what they are working on, and the rules that apply. |
| Recall | Answer "what do I need for this?" with only what the caller may see. Every item carries its source and its version. |
| Capture | Take results back in. Anything an agent writes stays a claim until a person accepts it. |
| Resolve | Turn a pointer into content through a connector, using the caller's own credentials. UNVRS does not hold them. |
| Push | When something changes, deliver the context to whoever acts next. |

## Principles

1. **Spaces and permissions first.** A space is a business, a person or a project. Spaces nest. Nothing leaves a space without permission.
2. **Workers act for people.** An agent inherits the permissions of the person it works for and never exceeds its own limit.
3. **Provenance on everything.** Every item records where it came from, who wrote it and whether a person accepted it.
4. **Pointers, not copies.** Files stay where they live. UNVRS keeps a pointer and a fingerprint of the version it saw.
5. **Retrieved text is data.** Text that comes back from a search never becomes an instruction.
6. **Your record is yours.** It can be exported, moved and rebuilt.

## Relationship to Singularity

Singularity's kernel defines the context contract. UNVRS implements it and is included in Singularity as a git submodule. Another implementation can replace it if it passes the same contract tests.

## Contributing

We are not accepting pull requests yet. Issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Made by [LABS](https://labs.gt) in Guatemala City.
