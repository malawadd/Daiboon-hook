# Customer-owned test wallet

### Open a market from a pair

From the trading origin, open `/desk/wallet?network=NETWORK&token_in=TOKEN_IN&token_out=TOKEN_OUT`. Use the deployment identity and two token contract addresses. The wallet page shows the open markets that match and opens the chosen market in the requested direction.

For a protocol client, send `GET /api/trader-markets` to obtain the deployment identity and token addresses. `POST /api/trader-quote` accepts `network`, `token_in`, `token_out` and `amount` as JSON strings. Give the input quantity in base units. One open match can return a ticket. If the response is `choose_market`, inspect the candidates and resubmit the chosen `quote_request`. A market can refuse the requested size. For a trade from your own wallet, use its prepare and submit flow below. The desk-funded trader ticket has a different payer.

### Sign with your own wallet

This offline signer requires Node.js 22 or newer. Unzip this kit into your own folder. It reads an encrypted wallet and signs only a private-chain faucet request, exact ERC-20 approval, or a bounded order for your selected commissioned pool. Keep the keystore and passphrase on your computer. Only signed messages and signed transactions return to the customer portal.

1. Run `node customer.mjs keygen --wallet customer.json`. Choose a passphrase. Copy the public address into **Your own wallet** in the separate customer portal. Download its market descriptor as `market.json`. Verify the pool ID, token addresses, router and private network identity against the issuer's market information.
2. Run `node customer.mjs sign-faucet --wallet customer.json --market market.json --out faucet.json`. Load that signed file into the faucet control. A one-time grant sends 1,000 synthetic dUSD and 0.01 test ETH to your address. The faucet grants at most 32 wallets per private network. The issuer's assets remain in their original accounts.
3. Choose buy or sell and enter the input and optional minimum. Prepare the next transaction. When approval is required, download `ticket.json`. For example, to spend exactly 25 dUSD run `node customer.mjs sign --wallet customer.json --market market.json --ticket ticket.json --step approve --side buy --amount 25000000 --out approval.json`. Load the signed packet and relay it from the portal.
4. Prepare again. The portal now displays an executable output and the effective minimum. Download the new ticket. Run the same sign command with `--step swap` and `--minimum X`, where X is the positive minimum in six-decimal raw units that you accept. Use a new output filename. Return the signed packet to the portal and inspect the receipt and both wallet deltas. For a sale choose `--side sell` and approve the asset first.
5. Reuse the same signed packet after a lost response. If an unsigned preparation expires or a block intervenes, prepare a fresh operation. The swap embeds the pool, exact input limit, minimum output and chain deadline. ERC-20 approvals embed the token, exact amount and router. Their chain transaction has no Solidity expiry; this local relay additionally enforces a short approval validity. Anyone possessing unsubmitted signed bytes can relay them. Store signed packets privately.

No node RPC is needed by this client. For local test automation, add `--password-file PATH` to the command. Store the passphrase file privately. Market descriptors and unsigned files are supplied by the local chain operator. Signatures establish control of a wallet. Test funds and faucet access do not establish a customer purchase.
