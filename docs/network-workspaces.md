# Testnet and fork workspaces

Open **Testnet & forks** from the issuer desk. The network selector offers Base Sepolia and local forks of Base and Unichain. Select **Portfolio** to return to the issuer desk.

## Walk through a market

1. On the first visit, select **Take tour** or **Explore on my own**. The header reopens the tour. Its overview and task chapters highlight the actual controls. The trader chapter lets visitors request a quote and inspect an existing settlement before signing anything.
2. In **Market**, select the issuer, vault, supplier, pool or service escrow. Compare the remaining allowance with the original budget and signed net outflow. Quote proceeds entering the pool can raise the remaining allowance above the initial budget.
3. Open the environment selector in the header. Choose **New fork**, a source network and a pair. The picker can preview the token contracts and opening price. A custom pair with no direct reference requires an explicit opening price. Once the market opens, use its selector to switch between markets on the same fork.
4. Select **Trader** under **Workspace role**. Choose **Buy** or **Sell**, enter an amount and select **Get quote**. Forks can compare the hooked pool against a direct venue quote at the pinned source block. **Review order** shows the signer and minimum proceeds. A required allowance is a separate reviewed transaction. If a sale exceeds the issuer cap and a smaller amount qualifies, the visitor can explicitly review the smaller sale.
5. Open **Receipts**. Select the trade to inspect its canonical block, actual wallet transfers and the pool swap. Use the receipt URL to revisit the same transaction on that environment.
6. Select **Supplier** or **Standby supplier** to inspect agreements, accept an offer, change an authorized fee or claim vested pay. **Issuer → Operations** can activate funded standby coverage. **Commission** lets a connected issuer create, fund and launch an independent market. The issuer can rehearse pausing, closing positions and recovering inventory under **Recovery**. Each transaction has its own confirmation.

## Choose the environment

| Environment | Opening pair | Other preset pairs | Provenance |
| --- | --- | --- | --- |
| Base Sepolia | dBA/dUSD | Independently issued test assets | Shared public market on chain 84532 |
| Base fork | AERO/USDC | USDbC/USDC, cbETH/WETH, WETH/USDC | Base block 65,042,892 |
| Unichain fork | UNI/USDC | USDT0/USDC, WBTC OFT/USDC, WETH/USDC | Unichain block 65,450,002 |

WETH/USDC provides a common comparison on both source chains. Each fork works with the original token contracts and canonical v4 PoolManager at its pin. Each personal instance has a separate wallet chain ID and local balances. Use the environment picker to add another market, stop the fork or resume its saved state. Use the same browser profile for access to personal forks and the action journal. Creating and resuming forks require historical RPC access. The host can set `DAIBOON_BASE_FORK_RPC`, `DAIBOON_UNICHAIN_FORK_RPC` and `DAIBOON_BASE_SEPOLIA_RPC` as needed.

## Accounts and funding

**Prepared account** selects a host-held signer for the displayed role. Selecting a different role selects that role’s prepared wallet. **Connect** uses an installed browser wallet. The connected account stays the signer when moving between roles, and onchain ownership, invitations and operator permissions determine what it can do. On a fork, **Prepare fork balances** provisions local tokens and gas. On Sepolia, a connected wallet supplies its own test ETH and can mint disposable quote tokens.

The shared Sepolia market supports trades, fee changes within the issuer’s bounds, standby handover and claims. Use an independent market for issuer withdrawal and recovery.

To play the supplier with a separate wallet, open **Commission → Supplier wallets** on the issuer side. Specify the primary and standby addresses before issuing the market. On a personal fork the issuer can enroll the guest supplier in the fork’s local registry. Switch the signing account to the invited wallet for service acceptance and claims. On Sepolia the curator must already have approved each supplier address in the deployed registry.

Check **Operations** for current service coverage and **Market** for the active hook policy.

[Public deployment manifest](../demo-network/base-sepolia.json) · [Fork execution evidence](../demo-network/fork-evidence.json) · [Live handover receipt](https://base-sepolia.blockscout.com/tx/0xe307fd018a1ffd791590b077c9329b92090b616887cc289bce9b450864bff78c)
