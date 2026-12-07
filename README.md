# UNVRS

**The context fabric.** *UNVRS is a working name.*

 UNVRS delivers the right context to the right person or agent at the right time, and takes their results back in, with the source and permission of every item.

It is the default context driver for [Singularity](https://github.com/labs-md/singularity-next-gen), where it runs through every layer of the stack. It is also designed to be used on its own, with any tool that needs context it does not own.

The TypeScript package implements the five context operations. It includes an in-memory source and a reusable contract suite.

Terms such as space, worker and principal are defined in [Singularity's glossary](https://github.com/labs-md/singularity-next-gen/blob/main/GLOSSARY.md).

## The problem

Every tool and every agent session starts cold. The reason behind a decision, the rules of a space and the work already done live somewhere else, or nowhere. People repeat themselves, and agents act on half the picture.

## What UNVRS does

| Operation | What it does |
|---|---|
| Boot | When a person or an agent starts work, deliver a card: who they are, who they act for, which space they are in, active intents, applicable rules and the task. |
| Recall | Answer "what do I need for this?" with only what the caller may see. Every item carries its source and its version. |
| Capture | Take results back in. Anything an agent writes stays a claim until a person accepts it. |
| Resolve | Turn a pointer into content through a connector, using credentials that stay outside UNVRS. |
| Push | When something changes, deliver the context to whoever acts next. |

## Principles

1. **Spaces and permissions first.** A space is a business, a person or a project. Spaces nest. Nothing leaves a space without permission.
2. **Workers act for people.** An agent acts only through a delegation. Its effective roles are the intersection of its delegation cap and its principal’s current roles. The agent’s own roles grant no access and do not narrow the delegation.
3. **Provenance on everything.** Every item records where it came from, who wrote it and whether a person accepted it.
4. **Pointers, not copies.** Files stay where they live. UNVRS keeps a pointer and a fingerprint of the version it saw.
5. **Retrieved text is data.** Text that comes back from a search never becomes an instruction.
6. **Your record is yours.** It can be exported, moved and rebuilt.

## Relationship to Singularity

Singularity's kernel defines the context contract. UNVRS implements it and is included in Singularity as a git submodule. Another implementation can replace it if it passes the same contract tests.

## Development

Install Bun and run these commands from the repository root.

```sh
bun install
bun run verify
```

Verification checks the types, runs the contract suite and scans tracked files for private content.

Pass a `ContextSource` to `createDriver(source, bootBytes?)`. Each source represents one space. The host authenticates the actor and supplies identities, current permissions, versioned records, event subscriptions and resolvers. Give each current record a unique ID. Set its boot field only for an active intent or an applicable rule. The host checks write permission when recording a claim and keeps connector credentials inside its resolvers.

Carry the acting person's ID in `who.principal` on each delegated call. Boot also accepts it as an explicit argument. Boot lists identity, then active intents (goal and reason), then rules. Within each group it fits whole entries by descending priority, breaking ties by ID. If an entry is too large, boot skips it and tries the remaining entries. The card reports how many visible intents and rules were omitted. The task uses the remaining space and ends with `…` when trimmed. Only a trimmed card carries `taskTruncated: true`. An untrimmed task can end in a literal ellipsis. Its default budget is 2048 UTF-8 bytes of JSON. It rejects a budget too small for the required fields. Recall weights a title match three times as heavily as a body match and breaks ties by record ID.

Resolve passes copies of the actor and pointer to the host. Changes made by the resolver cannot change the caller’s inputs or the identity used for the final access check. After the fetch it checks current access, source, scheme and version again before returning content. Resolve requires the host result to contain a string `text`. The driver returns the text as data with the source and version of the authorized record. Always fence retrieved text before inserting it into a model prompt. Use `fenceRetrievedText(text)` to wrap the original text between two matching, randomly generated boundary lines. Tell the model to treat the enclosed text as data.

A push subscriber can supply `onError(error)` in its subscription to receive errors from delivery-time permission checks or its callback, including rejected promises. Errors from the reporter itself are contained. Other subscribers still receive the event.

For an in-memory example, start with a person and capture an observation.

```ts
import { createDriver, MemorySource } from '@labs-md/unvrs'

const source = new MemorySource('garden')
source.identities.set('editor', { kind: 'person', active: true, roles: ['claims'] })
const driver = createDriver(source)
const who = { id: 'editor' }
await driver.capture(who, { title: 'Seedlings', body: 'Three leaves appeared.' })
const observations = await driver.recall(who, 'leaves')
```

## Run the contract against a host store

The contract suite requires Bun's test runner. In a Bun test file, call `runContractTests(createDriver)` to use the default `memoryFixture()`. To exercise your own store, pass a fixture factory as shown below. The driver factory receives the source and the boot byte budget.

```ts
import { createDriver } from '@labs-md/unvrs'
import { runContractTests, type ContractFixture } from '@labs-md/unvrs/contract'
import { openTestStore } from './test-store'

runContractTests(createDriver, {
  async createFixture(): Promise<ContractFixture> {
    const store = await openTestStore('workspace')
    return {
      source: store.contextSource,
      putIdentity: (id, identity) => store.putIdentity(id, identity),
      setDelegation: (actor, principal, roles) => store.setDelegation(actor, principal, roles),
      putItem: item => store.putItem(item),
      setResolver: (scheme, resolver) => store.setResolver(scheme, resolver),
      emit: event => store.publishAndWait(event),
      close: () => store.close(),
    }
  },
})
```

Implement `openTestStore` in your host's test helpers. Each call must create an empty, isolated store with the logical space name `workspace`. Route the fixture operations through your host's commands. Register each identity ID once per store. Later identity writes update roles or permanently deactivate the identity. The suite never requests reactivation or a second registration. Item writes replace the record with that ID. The suite passes fresh input data to the fixture on each write and event. Delegation writes replace the role cap for that actor and principal. Resolver writes replace the handler for that scheme. Operations may return promises. A write must be visible when it completes, and event publication must wait for every subscriber’s delivery to finish. The suite calls the optional `close` after each case, including on failure. Run the file with `bun test`.

## Contributing

Pull requests are limited to collaborators for now. Issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Made by [LABS](https://labs.gt) in Guatemala City. The license does not cover the project names; see [TRADEMARKS.md](TRADEMARKS.md).
