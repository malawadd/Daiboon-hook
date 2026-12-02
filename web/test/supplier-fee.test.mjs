import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultSupplierFee } from '../src/lib/desk/commission.js';

const supplier = '0x000000000000000000000000000000000000abcd';
const record = {
  status: 'active',
  request: { lp_fee_terms: { minimum: 200, opening: 500, maximum: 500 } },
  provider_wallet: supplier.toUpperCase(),
  selection: { offer_id: 'accepted' },
  own_offers: [{ id: 'other', parameters: { fee: 450 } }, { id: 'accepted', parameters: { fee: 400 } }],
  market: { pool: { lpFee: 500 }, vault: { operator: supplier, positionCount: 0, planNonce: '0' } },
};

test('the offer form uses the issuer opening and the first operation uses the selected offer', () => {
  assert.equal(defaultSupplierFee(record, false), 500);
  assert.equal(defaultSupplierFee(record, true), 400);
  assert.equal(defaultSupplierFee({ ...record, selection: null }, true), 500);
  assert.equal(defaultSupplierFee({ ...record, provider_wallet: '0x000000000000000000000000000000000000eeee' }, true), 500);
  assert.equal(defaultSupplierFee({ request: {} }, false), 3000);
});

test('later operations use the current fee, including an intentional change to zero', () => {
  const managed = structuredClone(record);
  managed.market.vault.positionCount = 1;
  assert.equal(defaultSupplierFee(managed, true), 500);
  managed.market.pool.lpFee = 350;
  assert.equal(defaultSupplierFee(managed, true), 350);
  managed.market.vault.positionCount = 0;
  managed.market.vault.planNonce = '1';
  managed.market.pool.lpFee = 500;
  assert.equal(defaultSupplierFee(managed, true), 500);
  managed.request.lp_fee_terms.minimum = 0;
  managed.market.pool.lpFee = 0;
  assert.equal(defaultSupplierFee(managed, true), 0);
});
