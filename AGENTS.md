# Daiboon development

Daiboon commissions and operates issuer-funded Uniswap v4 markets. Keep issuer inventory, operator authority, pool rules and service compensation explicit. Preserve operator continuity and issuer recovery through the normal workflow.

Use the root README for commands and the technical docs for architecture and interfaces. Verify changes through app tests, the private-chain lifecycle, and the Solidity tests where appropriate. The local runtime uses synthetic funds. Public deployment, real capital movement and external submissions require explicit authorization.

The optional local archive is [agentic-referance/](agentic-referance/). When it is present, read [its AGENTS.md](agentic-referance/AGENTS.md) for the project's history, earlier scope decisions and retained evidence. The archive is Git-ignored and may be absent from a fresh checkout. Keep application and test dependencies within the tracked tree.
