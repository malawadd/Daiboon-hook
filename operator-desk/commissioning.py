"""Procure operating services for a real, disposable issuer-owned v4 market.

The database records proposals and role choices. Only observed contracts establish
an operator's authority, an earned retainer, payment or inventory recovery.
"""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from threading import Lock
import time
import zlib
from uuid import uuid4
from weakref import WeakValueDictionary

from evm_hash import keccak256
from mandates import Conflict, canonical
from provider_offers import bind_identity, build_challenge, recover, wallet_address
from commission_journal import ConvexCommissionJournal, use_convex


def _now():
    return datetime.now(timezone.utc).isoformat()


def _hash(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def _text(value, label, limit=600):
    if not isinstance(value,str) or not 1 <= len(value.strip()) <= limit:
        raise ValueError('Supply '+label)
    return value.strip()


def _uint(value, label, *, zero=False):
    if not isinstance(value,str) or not re.fullmatch(r'0|[1-9][0-9]{0,28}',value) or not int(not zero)<=int(value)<2**96:
        raise ValueError(label+' must be a six-decimal base-unit integer string in range')
    return value


def _number(value, label, low, high):
    if type(value) is not int or not low<=value<=high:
        raise ValueError(f'{label} must be an integer from {low} to {high}')
    return value


def _one(value, choices, label):
    if value not in choices:
        raise ValueError('Unsupported '+label)
    return value


def _token(body):
    t=body.get('token')
    if not isinstance(t,str) or not re.fullmatch(r'[a-zA-Z0-9_.:-]{1,128}',t):
        raise ValueError('Supply a unique request token')
    return t


from issuer_accounts import named_role, prepare_tables as prepare_issuer_accounts, check_registered

def _issuer_role(value):
    if value in ('issuer','issuer2') or named_role(value):return value
    raise ValueError('Unsupported issuer')

def _request(body):
    required={'title','issuer','objective','asset_inventory','quote_inventory','service_budget','term_seconds','trade_size',
              'direction','max_deploy_bps','fee_rights','exit_right','reference','token'}
    if not required<=body.keys()<=required|{'flow_budget','issuer_wallet','lp_fee_terms'}:
        raise ValueError('Invalid commissioning request fields')
    req={k:_uint(body[k],k) for k in ('asset_inventory','quote_inventory','trade_size')}
    req['service_budget']=_uint(body['service_budget'],'service budget',zero=True)
    req.update(title=_text(body['title'],'market title',80),objective=_text(body['objective'],'objective'),
               reference=_text(body['reference'],'reference basis'),issuer=_issuer_role(body['issuer']),
               direction=_one(body['direction'],('asset_to_quote','quote_to_asset'),'direction'),
               max_deploy_bps=_number(body['max_deploy_bps'],'deployment ceiling',1,10000),
               fee_rights=_one(body['fee_rights'],('issuer','none'),'fee rights'),
               exit_right=_one(body['exit_right'],('issuer_recall','locked'),'exit right'),
               term_seconds=_number(body['term_seconds'],'service duration',600,2592000),
               flow_budget=_uint(body.get('flow_budget',body['quote_inventory']),'quote outflow allowance',zero=True))
    if len(req['title'])<2:
        raise ValueError('Market title must contain at least two characters')
    wallet=body.get('issuer_wallet')
    if wallet is not None and (not isinstance(wallet,str) or not re.fullmatch(r'0x[0-9a-fA-F]{40}',wallet) or int(wallet,16)==0):
        raise ValueError('Invalid issuer wallet')
    req['issuer_wallet']=wallet.lower() if wallet else None
    if 'lp_fee_terms' in body:
        fees=body['lp_fee_terms']
        if not isinstance(fees,dict) or set(fees)!={'minimum','opening','maximum'}:
            raise ValueError('Supply the minimum, opening and maximum LP fee in ppm')
        low=_number(fees['minimum'],'minimum LP fee',0,100000)
        high=_number(fees['maximum'],'maximum LP fee',low,100000)
        req['lp_fee_terms']=dict(minimum=low,opening=_number(fees['opening'],'opening LP fee',low,high),maximum=high)
    return req


POLICIES={
    'range':('Broad range retainer','operator','passive',30_000_000,
             'Keep the full configured range, 90% maximum deployment and a fixed fee.'),
    'inventory':('Inventory-sensitive retainer','operator3','inventory',100_000_000,
                 'Recenter near the observed tick. Under 35% outflow headroom widen the band, raise the bounded fee and reduce deployment from 90% to 70%.'),
    'self':('Issuer keeps the existing process','issuer','none',0,
            'No delegated operation, prepaid service, included quote or new pool. Existing manual cost is unknown.'),
}


def _offer(req,term,key,fee_claim='retainer'):
    name,role,strategy,daily,description=POLICIES[key]
    total=(daily*term['term_seconds']+86399)//86400
    primary=total*8//10
    reasons=[]
    if key!='self':
        if req['max_deploy_bps']<9000: reasons.append('The strategy can deploy 90%, above the requested ceiling.')
        if req['exit_right']!='issuer_recall': reasons.append('This vault requires issuer-owned recallable capital.')
        if req['fee_rights']!='issuer': reasons.append('This direct position allocates LP fees to the issuer vault.')
        if fee_claim!='retainer': reasons.append('Provider cannot collect the issuer position’s LP fees.')
        if total>int(term['service_budget']): reasons.append('Fixed primary and standby retainers exceed the service budget.')
        if req['direction']=='asset_to_quote' and int(req['flow_budget'])==0: reasons.append('Positive quote outflow is outside the zero outflow budget.')
    result={'id':key,'name':name,'role':req['issuer'] if key=='self' else role,'strategy':strategy,'policy':description,
            'fee_claim':'none' if key=='self' else fee_claim,'total_price':str(total),'primary_price':str(primary),
            'standby_price':str(total-primary),'max_deploy_bps':0 if key=='self' else 9000,'reasons':reasons,'eligible':not reasons,
            'authority':'No delegation' if key=='self' else 'Issuer owns inventory and recall; accepted operators may manage this vault under its hook policy.',
            'pricing_basis':'Synthetic reference offer in six-decimal quote units. Daily rate prorated to the proposed term, rounded up.',
            'term_seconds':term['term_seconds'],'daily_price':str(daily)}
    result['sha256']=_hash(result)
    result['review']=None
    return result


def _project(market):
    if not market:
        return dict(earned=None,paid=None,unpaid=None,reserved=None,escrow_balance=None,refundable=None,agreements=[],
                    recovery='no market provisioned')
    service=market['service']; agreements=service['agreements']
    earned=sum(int(a['earned']) for a in agreements);paid=sum(int(a['paid']) for a in agreements)
    unpaid=sum(int(a['claimable']) for a in agreements)
    escrow=int(market['balances']['escrow']['quote']);reserved=int(service['reserved'])
    reconstructed=0
    ids=set()
    for a in agreements:
        total,paid_amount=int(a['total']),int(a['paid'])
        start,end=a['start'],a['end']
        if end<=start or a['id'] in ids:raise ValueError('Invalid or duplicate escrow agreement')
        ids.add(a['id'])
        when=a['cancelledAt'] if a['cancelled'] else market['blockTimestamp']
        vested=(total*max(0,min(end,when)-start)//(end-start)) if a['accepted'] else 0
        if not 0<=paid_amount<=vested or vested!=int(a['earned']) or int(a['claimable'])!=vested-paid_amount:
            raise ValueError('Escrow agreement amounts do not reconcile with signed coverage and observed chain time')
        reconstructed+=(vested if a['cancelled'] else total)-paid_amount
    if reconstructed!=reserved or unpaid!=earned-paid or not 0<=unpaid<=reserved<=escrow:
        raise ValueError('Escrow obligations do not reconcile with the observed balance')
    inventory=market['inventory']
    has_position=bool(market['vault']['positionCount'])
    has_idle=int(inventory['idleAsset']) or int(inventory['idleQuote'])
    recovery='positions open' if has_position else ('idle inventory in vault' if has_idle else 'vault inventory zero')
    return dict(coverage_active=market['vault']['managementReady'],observed_epoch=market['vault']['epoch'],
                active_operator=market['vault']['operator'],earned=str(earned),paid=str(paid),unpaid=str(unpaid),reserved=str(reserved),escrow_balance=str(escrow),
                refundable=str(escrow-reserved),agreements=agreements,recovery=recovery,
                observed_block=market['blockNumber'],observed_hash=market['blockHash'],
                lp_fees_asset=inventory['collectedAssetFees'],lp_fees_quote=inventory['collectedQuoteFees'],
                operator_company_revenue=None,quote_token=market['contracts']['quote']['address'])


def _entry(w,key):
    return next(r for r in w['offers'] if r['id']==key)


def _active_role(market):
    address=market['vault']['operator'].lower()
    return next((role for role,account in market['roles'].items() if account.lower()==address),None)


def _external_role(role):
    return isinstance(role,str) and re.fullmatch('external_0x[0-9a-f]{40}',role) is not None


def _native_primary(offer):
    identity=offer.get('provider_identity',{})
    return {'primaryWallet':identity['provider_wallet']} if identity.get('execution_mode')=='provider_owned' else {}


def _actions(w):
    actions=[]
    def add(action,role,**fields):
        actions.append(dict(action=action,role=role,**fields))
    issuer=w['request']['issuer']; status=w['status']; m=w['market']
    if status in ('requested','selected'):
        if status=='selected': add('provision',issuer)
        if status=='requested':
            for contributor in ('operator','operator3'):add('import_offer',contributor)
        for offer in w['offers']:
            key=offer['id']
            if status=='requested':
                if key in ('range','inventory'): add('propose',offer['role'],offer_id=key)
                add('review','curator',offer_id=key)
            if offer['eligible'] and offer['review'] and offer['review']['decision']=='approve':
                add('select',issuer,offer_id=key)
    if not m:
        return actions
    add('refresh',issuer)
    if status in ('awaiting_acceptance','ready','active'):
        providers=['operator','operator3','fallback']
        providers.extend(sorted({a['role'] for a in w['service']['agreements'] if _external_role(a['role'])}))
        for provider in providers:add('provider_approval','curator',provider=provider)
    for a in w['service']['agreements']:
        if int(a['claimable'])>0 and not _external_role(a['role']): add('claim',a['role'],agreement_id=str(a['id']))
    if status=='awaiting_acceptance':
        for role in w['pending_roles']:
            if not _external_role(role):add('accept',role)
    if status=='ready': add('launch',issuer)
    if status=='active':
        if m['vault']['managementReady'] and not m['policy']['paused']:
            active=_active_role(m)
            if active and not w.get('outage'):
                if not _external_role(active):
                    add('operate',active)
                if not _external_role(active) or int(m['vault']['fallback'],16):add('compare',issuer)
        if not m['policy']['paused']:
            add('quote','trader')
            if w.get('last_quote'): add('trade','trader')
        if int(m['vault']['fallback'],16)>0: add('replace',issuer)
        if w.get('comparison') and w['comparison'].get('operator_epoch',w['epoch'])==w['epoch']:
            for branch in w['comparison']['branches']:
                add('assess','curator',offer_id=branch['offer_id'])
        if not w.get('outage'): add('outage',issuer)
        add('renew',issuer)
    if status in ('awaiting_acceptance','ready','active'): add('end',issuer)
    if status in ('ended','recovered'): add('close',issuer)
    return actions


def _public(w):
    return dict(w,allowed_actions=_actions(w),enforcement={
        'contract':'Issuer owns the vault and recall. Registry eligibility, accepted primary and standby, policy fee and outflow bounds, plan nonce/epoch, escrow reservation, vested fees and provider payout are checked onchain.',
        'desk':'Offer pricing, curator qualification, optional external issuer consent and the maximum deployment fraction constrain the commissioning desk. A raw contract call is subject to the vault’s own limits.',
        'measured':'Requested trade size and service quality are measured from quotes, settled trades and matched trials. The declared reference is an issuer input.',
        'offchain':'A verified provider signature identifies the commercial wallet. Staffing, operator independence, and commercial demand are unverified. Each signed offer discloses the execution mode and payee.',
    })


def _config(w):
    r=w['request'];offer=_entry(w,w['selection']['offer_id'])
    fees=r.get('lp_fee_terms',{'minimum':500,'opening':3000,'maximum':10000})
    return dict(name=r['title'],symbol='OM'+w['id'][:6],issuerRole=r['issuer'],objective=r['objective'],
                assetInventory=r['asset_inventory'],quoteInventory=r['quote_inventory'],flowBudget=r['flow_budget'],
                tradeSize=r['trade_size'],serviceBudget=offer['total_price'],serviceSeconds=w['term']['term_seconds'],
                minFee=fees['minimum'],maxFee=fees['maximum'],initialFee=fees['opening'],minTick=-12000,maxTick=12000)


def _new_commission(request):
    term={key:request[key] for key in ('term_seconds','service_budget')}
    return dict(id=uuid4().hex,revision=1,epoch=0,status='requested',request=request,term=term,market=None,qualifications={},
                selection=None,pending_roles=[],service=_project(None),consents=[],outage=None,last_quote=None,comparison=None,
                offers=[_offer(request,term,key) for key in POLICIES],
                history=[{'revision':1,'action':'create','role':request['issuer'],'recorded_at':_now(),'receipts':[],
                          'result':{'evidence':'Local request only. Reference suppliers, capital and buyer are synthetic.'}}])


def _bind_signed_offer(w,ch,sig):
    offer=_import_offer(w['request'],w['term'],ch['role'],ch['offer'])
    if any(o['id']==offer['id'] for o in w['offers']):raise Conflict('Offer identifier already in use')
    identity={k:ch[k] for k in ('provider_wallet','execution_mode','execution_wallet','challenge_id','message','request_sha256')}
    identity.update(signature=sig.lower(),signed_revision=ch['revision'],signed_offer_sha256=ch['offer_sha256'])
    bind_identity(offer,identity)
    w['offers'].append(offer)
    body=dict(action='submit_provider_offer',role=ch['role'],revision=ch['revision'],token='signed-offer:'+ch['challenge_id'])
    result=dict(offer_id=offer['id'],provider_wallet=ch['provider_wallet'],offer_sha256=offer['sha256'],reasons=offer['reasons'])
    return body,result


def _advance(w,b,result,receipts,*,incremental=False):
    proof=None
    if b['action']=='compare':
        raw=canonical(result).encode()
        fingerprint=hashlib.sha256(raw).hexdigest()
        proof=dict(digest=fingerprint,report=zlib.compress(raw))
        w['comparison']['sha256']=fingerprint
        result=w['comparison']
    w['revision']+=1
    row=dict(revision=w['revision'],action=b['action'],role=b['role'],recorded_at=_now(),requestId=w['id']+':'+b['token'],
             body={k:v for k,v in b.items() if k not in ('token','consent_id','id','raw_transaction')},receipts=receipts,result=result)
    if w['market']:
        row.update(block=w['market']['blockNumber'],block_hash=w['market']['blockHash'],
                   network_identity=w['market']['networkIdentity'],market_id=w['market']['id'])
    if incremental:
        w.pop('history',None)
        history=dict(entry=canonical(row))
    else:
        w['history'].append(row)
        history={}
    return dict(state=canonical(w),response=canonical(_public(w)),proof=proof,status=w['status'],**history)


class Commissioning:
    def __new__(cls,*args,**kwargs):
        if cls is Commissioning and use_convex():
            return object.__new__(_ConvexCommissioning)
        return object.__new__(cls)

    def __init__(self,path,run=None,consent_check=None):
        self.path=Path(path);self.path.parent.mkdir(parents=True,exist_ok=True)
        self.run=run;self.consent_check=consent_check
        with closing(self._db()) as db:
            prepare_issuer_accounts(db)
            db.executescript("""
            CREATE TABLE IF NOT EXISTS commissions (id TEXT PRIMARY KEY,state TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS commission_commands
            (token TEXT PRIMARY KEY, commission_id TEXT NOT NULL, digest TEXT NOT NULL,
             response TEXT, status TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS commission_comparisons
            (commission_id TEXT NOT NULL, digest TEXT NOT NULL, report BLOB NOT NULL,
             PRIMARY KEY(commission_id,digest));
            CREATE TABLE IF NOT EXISTS provider_challenges
            (id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL,
             signature TEXT, response TEXT);
            CREATE TABLE IF NOT EXISTS commission_preparations
            (token TEXT PRIMARY KEY, native TEXT NOT NULL, working_state TEXT NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS one_pending_commission_command
            ON commission_commands(commission_id) WHERE status='pending';
            """)

    def _db(self):
        return sqlite3.connect(self.path,timeout=20)

    def list(self):
        with closing(self._db()) as db:
            rows=[json.loads(row[0]) for row in db.execute('SELECT state FROM commissions ORDER BY rowid DESC')]
        return {'requests':[dict(id=w['id'],revision=w['revision'],title=w['request']['title'],status=w['status'],
                                 issuer=w['request']['issuer']) for w in rows]}

    def get(self,identifier,*,history=True):
        with closing(self._db()) as db:
            row=db.execute('SELECT state FROM commissions WHERE id=?',(identifier,)).fetchone()
            if not row:raise KeyError('Unknown commission')
            w=json.loads(row[0])
            pending=db.execute("SELECT token FROM commission_commands WHERE commission_id=? AND status='pending'",(identifier,)).fetchone()
        if not history:w.pop('history',None)
        return dict(_public(w),pending_token=pending[0] if pending else None)

    def comparison(self,identifier,digest):
        if not isinstance(digest,str) or not re.fullmatch(r'[0-9a-f]{64}',digest):
            raise ValueError('Provide the comparison SHA-256')
        with closing(self._db()) as db:
            row=db.execute('SELECT report FROM commission_comparisons WHERE commission_id=? AND digest=?',
                           (identifier,digest)).fetchone()
        if not row:raise KeyError('Unknown comparison for this commission')
        raw=zlib.decompress(row[0])
        if hashlib.sha256(raw).hexdigest()!=digest:raise ValueError('Saved comparison checksum mismatch')
        return json.loads(raw)

    @staticmethod
    def _prior(db,token,digest):
        row=db.execute('SELECT digest,response,status FROM commission_commands WHERE token=?',(token,)).fetchone()
        if row and row[0]!=digest: raise Conflict('Request token already identifies different inputs')
        return row

    def create(self,body):
        token=_token(body);r=_request(body);digest=_hash(['create',body])
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            prior=self._prior(db,token,digest)
            if prior:return json.loads(prior[1])
            check_registered(db,r['issuer'])
            w=_new_commission(r)
            if named_role(r['issuer']):
                owner=db.execute('SELECT name,address FROM issuer_accounts WHERE role=?',(r['issuer'],)).fetchone()
                w['capital_owner']={'role':r['issuer'],'name':owner[0],'address':owner[1]}
            db.execute('INSERT INTO commissions VALUES (?,?)',(w['id'],canonical(w)))
            result=_public(w)
            db.execute('INSERT INTO commission_commands VALUES (?,?,?,?,?)',(token,w['id'],digest,canonical(result),'done'))
            return result

    def provider_challenge(self,body):
        fields={'id','revision','token','role','provider_wallet','execution_mode','offer'}
        if not isinstance(body,dict) or set(body)!=fields:raise ValueError('Invalid provider challenge fields')
        token=_token(body);digest=_hash(body)
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            prior=db.execute('SELECT digest,payload FROM provider_challenges WHERE token=?',(token,)).fetchone()
            if prior:
                if prior[0]!=digest:raise Conflict('Challenge token already identifies different terms')
                return json.loads(prior[1])
            row=db.execute('SELECT state FROM commissions WHERE id=?',(body['id'],)).fetchone()
            if not row:raise KeyError('Unknown commission')
            w=json.loads(row[0])
            if type(body['revision']) is not int or w['revision']!=body['revision'] or w['status']!='requested':
                raise Conflict('Request is closed or its revision has changed')
            role=_one(body['role'],('operator','operator3'),'commercial role')
            offer=_import_offer(w['request'],w['term'],role,body['offer'])
            if any(o['id']==offer['id'] for o in w['offers']):raise Conflict('Offer identifier already in use')
            ch=build_challenge(w,body,offer,_hash)
            db.execute('INSERT INTO provider_challenges VALUES (?,?,?,?,NULL,NULL)',
                       (ch['challenge_id'],token,digest,canonical(ch)))
            return ch

    def provider_challenge_info(self,challenge_id):
        with closing(self._db()) as db:
            row=db.execute('SELECT payload FROM provider_challenges WHERE id=?',(challenge_id,)).fetchone()
        if not row:raise KeyError('Unknown provider challenge')
        return json.loads(row[0])

    def submit_provider_offer(self,body):
        if not isinstance(body,dict) or set(body)!={'challenge_id','signature'}:raise ValueError('Supply challenge_id and signature')
        ch=self.provider_challenge_info(body['challenge_id'])
        sig=body['signature']
        recover(ch,sig)
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            prior=db.execute('SELECT response FROM provider_challenges WHERE id=?',(ch['challenge_id'],)).fetchone()[0]
            if prior:return json.loads(prior)
            if int(time.time())>=ch['expires_at']:raise Conflict('Provider challenge expired; request a fresh challenge')
            row=db.execute('SELECT state FROM commissions WHERE id=?',(ch['id'],)).fetchone()
            w=json.loads(row[0])
            pending=db.execute("SELECT 1 FROM commission_commands WHERE commission_id=? AND status='pending'",(w['id'],)).fetchone()
            if pending or w['status']!='requested' or w['revision']!=ch['revision'] or _hash(w['request'])!=ch['request_sha256']:
                raise Conflict('Issuer request changed or has a pending operation; request a fresh challenge')
            b,offer_result=_bind_signed_offer(w,ch,sig)
            digest=_hash(ch)
            db.execute('INSERT INTO commission_commands VALUES (?,?,?,NULL,?)',(b['token'],w['id'],digest,'pending'))
            result=self._commit(db,w,b,digest,offer_result,[])
            db.execute('UPDATE provider_challenges SET signature=?,response=? WHERE id=?',(sig.lower(),canonical(result),ch['challenge_id']))
            return result

    def _provider_tx(self,body,action):
        if not isinstance(body,dict) or not {'id','provider_wallet','revision','token'}<=body.keys() or 'action' in body or 'role' in body:
            raise ValueError('Supply commission, provider wallet, revision and token')
        addr=wallet_address(body['provider_wallet'])
        return self._act(body['id'],dict(body,provider_wallet=addr,role='external_'+addr,action=action),provider=True)

    def provider_tx_prepare(self,body):
        return self._provider_tx(body,'provider_prepare')

    def provider_tx_submit(self,body):
        return self._provider_tx(body,'provider_submit')

    def act(self,identifier,body):
        return self._act(identifier,body,provider=False)

    def settle_customer_quote(self, identifier, body):
        return self._act(identifier, body, provider=False, customer=True)

    def settle_wallet_order(self,identifier,body):
        return self._act(identifier,body,provider=False,wallet_order=True)

    @staticmethod
    def _action_identity(identifier,body,provider,customer,wallet_order):
        if not isinstance(body,dict):raise ValueError('Expected a commission action')
        if body.get('id',identifier)!=identifier:raise ValueError('Conflicting commission identity')
        if (body.get('action') in ('provider_prepare','provider_submit'))!=provider:
            raise ValueError('Use the provider wallet endpoint for this operation')
        if ('customer_intent' in body) != wallet_order:
            raise ValueError('Submit externally signed orders via the customer portal')
        if ('customer_ticket' in body) != customer or customer and (body.get('role'),body.get('action')) != ('trader','trade'):
            raise ValueError('Use a saved trader quote for a customer order')
        return _token(body),_hash(['act',identifier,body])

    def _act(self,identifier,body,*,provider,customer=False,wallet_order=False):
        token,digest=self._action_identity(identifier,body,provider,customer,wallet_order)
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            prior=self._prior(db,token,digest)
            if prior and prior[2]=='done':return json.loads(prior[1])
            row=db.execute('SELECT state FROM commissions WHERE id=?',(identifier,)).fetchone()
            if not row:raise KeyError('Unknown commission')
            w=json.loads(row[0])
            if type(body.get('revision')) is not int or body['revision']!=w['revision']:
                raise Conflict('Commission revision changed. Refresh before proceeding.')
            pending=db.execute("SELECT token FROM commission_commands WHERE commission_id=? AND status='pending'",(identifier,)).fetchone()
            if pending and pending[0]!=token:raise Conflict('Reconcile the outstanding command with its original token before another action')
            if prior and prior[2]=='pending':
                prepared=db.execute('SELECT native,working_state FROM commission_preparations WHERE token=?',(token,)).fetchone()
                if not prepared:raise Conflict('Missing persisted command preparation')
                native,w=map(json.loads,prepared)
            else:
                native,local_result=self._prepare(w,body)
                if prior:
                    db.execute("UPDATE commission_commands SET status='pending' WHERE token=?",(token,))
                else:
                    db.execute('INSERT INTO commission_commands VALUES (?,?,?,NULL,?)',(token,identifier,digest,'pending'))
                if native is None:
                    return self._commit(db,w,body,digest,local_result,[])
                self._attach_consent(w,native)
                db.execute('INSERT OR REPLACE INTO commission_preparations VALUES (?,?,?)',
                           (token,canonical(native),canonical(w)))
        result=self._run_native(identifier,token,native,lambda: self._clear(token))
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            prior=self._prior(db,token,digest)
            if prior and prior[2]=='done':return json.loads(prior[1])
            self._apply(w,body,result)
            return self._commit(db,w,body,digest,result.get('result',{}),result.get('receipts',[]))

    def _attach_consent(self,w,native):
        if self.run is None:raise ValueError('A private commissioning runtime is required')
        if w['consents'] and w['consents'][-1]['revision']==w['revision']:
            expires=w['consents'][-1]['evidence'].get('expires')
            if type(expires) is not int:raise ValueError('Verified issuer consent expiry is missing')
            native['issuerConsentExpires']=expires

    def _run_native(self,identifier,token,native,rollback):
        if self.run is None:raise ValueError('A private commissioning runtime is required')
        native['requestId']=identifier+':'+token
        # Persist the operation identity before touching the private chain. If the process
        # goes away, the same token retrieves the runtime's original verified result.
        try:
            result=self.run(native)
        except Exception as exc:
            if getattr(exc,'rolled_back',False):
                rollback()
            raise
        if not isinstance(result,dict) or not result.get('ok'):
            detail=result.get('error','') if isinstance(result,dict) else ''
            message=str(detail.get('message','') if isinstance(detail,dict) else detail)[:400]
            if isinstance(result,dict) and result.get('outcome')=='rolled_back':
                rollback()
                raise ValueError('Private runtime refused the action and restored the prior state. '+message)
            raise ValueError('The operation outcome is uncertain. Reconcile using its original token. '+message)
        return result

    def _clear(self,token):
        with closing(self._db()) as db,db:
            db.execute("UPDATE commission_commands SET status='rolled_back' WHERE token=? AND status='pending'",(token,))
            db.execute("DELETE FROM commission_preparations WHERE token=? AND EXISTS "
                       "(SELECT 1 FROM commission_commands WHERE token=? AND status='rolled_back')",(token,token))

    def _commit(self,db,w,b,digest,result,receipts):
        completed=_advance(w,b,result,receipts)
        if completed['proof']:
            proof=completed['proof']
            db.execute('INSERT OR IGNORE INTO commission_comparisons VALUES (?,?,?)',
                       (w['id'],proof['digest'],proof['report']))
        db.execute('UPDATE commissions SET state=? WHERE id=?',(completed['state'],w['id']))
        db.execute('DELETE FROM commission_preparations WHERE token=?',(b['token'],))
        db.execute("UPDATE commission_commands SET response=?,status='done' WHERE token=? AND digest=?",
                   (completed['response'],b['token'],digest))
        return json.loads(completed['response'])

    def _prepare(self,w,b):
        a=b.get('action');role=b.get('role');r=w['request'];m=w['market']
        if a in ('provider_prepare','provider_submit'):return _prepare_supplier(w,b),None
        if 'customer_intent' in b:
            intent=b['customer_intent']
            if not m or w['status']!='active' or m['policy']['paused'] or intent['poolId']!=m['poolId']:
                raise Conflict('The signed order no longer targets an open market')
            expected='trade' if intent['step']=='swap' else 'customer_approval'
            if a!=expected or role!='customer_'+intent['customer'].lower():
                raise ValueError('Customer order and signer disagree')
            return dict(action='customerSubmit',marketId=m['id'],customerWallet=intent['customer'],
                        step=intent['step'],intentId=intent['id'],rawTransaction=b['raw_transaction']),None
        if a=='trade' and 'customer_ticket' in b:
            ticket=b['customer_ticket']
            if not m or w['status']!='active' or m['policy']['paused']:
                raise Conflict('Market is no longer accepting customer orders')
            if (ticket['market_id'],ticket['pool_id'],ticket['network'])!=(m['id'],m['poolId'],m['networkIdentity']):
                raise Conflict('Customer quote belongs to a different market')
            request=dict(action='swap',role='trader',marketId=m['id'],direction=ticket['direction'],exactInput=True,
                        amount=ticket['amount'],maxInput=ticket['amount'],minOutput=b['minimum_out'],
                        deadline=ticket['deadline'],quotedStateHash=ticket['state_hash'])
            if ticket.get('cap_authorization'):
                request['requireExactDebit']=True
            return request,None
        required={'assess':{'offer_id','decision','rationale','comparison_sha256'},'review':{'offer_id','decision','rationale'},'propose':{'offer_id','fee_claim'},
                  'import_offer':{'offer'},'select':{'offer_id'},'accept':set(),'provision':set(),
                  'launch':set(),'operate':set(),'compare':set(),'quote':set(),'trade':{'minimum_out'},
                  'replace':set(),'renew':{'term_seconds','service_budget'},'end':set(),
                  'provider_approval':{'provider','approved','scope','rationale'},'close':set(),'claim':{'agreement_id'},'refresh':set(),'outage':{'rationale'}}
        if a not in required or not isinstance(role,str):raise ValueError('Unknown commissioning action or role')
        common={'id','action','role','token','revision'}
        extra={'operate':{'parameters'},'compare':{'offer_id'},'renew':{'consent_id','offer_id'},'replace':{'consent_id'},'provision':{'consent_id'}}.get(a,set())
        if not required[a]<=b.keys()<=common|required[a]|extra:raise ValueError('Unexpected or missing fields for '+a)
        if not any(all(b.get(k)==v for k,v in opt.items()) for opt in _actions(w)):
            raise Conflict('This role or action is unavailable at the current stage')
        if a=='propose':
            fee_claim=_one(b['fee_claim'],('retainer','lp_fees'),'provider compensation claim')
            key=b['offer_id'];idx=next(i for i,x in enumerate(w['offers']) if x['id']==key)
            w['offers'][idx]=_offer(r,w['term'],key,fee_claim)
            return None,{'offer_sha256':w['offers'][idx]['sha256'],'reasons':w['offers'][idx]['reasons']}
        if a=='import_offer':
            offer=_import_offer(r,w['term'],role,b['offer'])
            if any(x['id']==offer['id'] for x in w['offers']):raise ValueError('Supply a distinct imported offer ID')
            w['offers'].append(offer)
            return None,{'offer_id':offer['id'],'offer_sha256':offer['sha256'],'reasons':offer['reasons']}
        if a=='review':
            offer=_entry(w,b['offer_id']);verdict=_one(b['decision'],('approve','reject'),'curator decision')
            if verdict=='approve' and not offer['eligible']:raise ValueError('Offer must be rejected: '+' '.join(offer['reasons']))
            offer['review']={'rationale':_text(b['rationale'],'curator rationale'),'decision':verdict,'offer_sha256':offer['sha256']}
            return None,offer['review']
        if a=='assess':
            comparison=w['comparison']; key=b['offer_id'];offer=_entry(w,key)
            if comparison['sha256']!=b['comparison_sha256'] or comparison['offer_digests'][key]!=offer['sha256']:
                raise Conflict('The report or provider terms changed; compare current offers again')
            decision=_one(b['decision'],('approve','reject'),'renewal qualification')
            if decision=='approve' and not offer['eligible']:raise ValueError('Cannot qualify an ineligible provider')
            evidence={'decision':decision,'rationale':_text(b['rationale'],'curator rationale'),
                      'offer_sha256':offer['sha256'],'comparison_sha256':comparison['sha256'],
                      'block_hash':comparison['restoredState']['blockHash']}
            w.setdefault('qualifications',{})[key]=evidence
            return None,evidence
        if a=='select':
            offer=_entry(w,b['offer_id']);review=offer['review']
            if not review or review['decision']!='approve' or review['offer_sha256']!=offer['sha256']:
                raise Conflict('This version of the offer has no current approval')
            w['selection']={'offer_id':offer['id'],'provider':offer['role'],'standby':None if offer['id']=='self' else 'fallback',
                            'terms_sha256':offer['sha256']}
            if offer.get('provider_identity'):
                identity=offer['provider_identity']
                if identity['execution_mode']=='provider_owned':w['selection']['provider']='external_'+identity['provider_wallet']
                w['selection'].update(commercial_wallet=identity['provider_wallet'],execution_mode=identity['execution_mode'],
                                      execution_wallet=identity['execution_wallet'],execution_role=('external_'+identity['provider_wallet']
                                      if identity['execution_mode']=='provider_owned' else offer['role']))
            w['status']='self_managed' if offer['id']=='self' else 'selected'
            return None,w['selection']
        if a=='outage':
            w['outage']={'rationale':_text(b['rationale'],'outage reason'),'operator':_active_role(m),'observed_block':m['blockNumber']}
            return None,dict(w['outage'],scope='Issuer incident report. Existing onchain operator authority remains until replacement or end.')
        if a in ('provision','replace','renew') and r.get('issuer_wallet'):
            if self.consent_check is None:raise ValueError('Configured issuer wallet consent is required')
            consent=self.consent_check(_public(w),b)
            if not isinstance(consent,dict) or not consent:raise ValueError('Missing verified issuer wallet consent')
            w['consents'].append(dict(action=a,revision=w['revision'],evidence=consent))
        if a=='provision':
            sel=w['selection']
            offer=_entry(w,sel['offer_id'])
            operation=dict(action='createCommission',config=_config(w),primary=offer['role'],standby='fallback',primaryBps=8000,**_native_primary(offer))
            if named_role(r['issuer']):operation['issuerAddress']=w['capital_owner']['address']
            return operation,None
        native={'action':{'refresh':'state','end':'endService','close':'closeCommission','trade':'swap'}.get(a,a),
                'role':role,'marketId':m['id']}
        if a=='launch' and m['vault']['launched']:native['action']='startCoverage'
        if a=='operate':
            offer=_entry(w,w['selection']['offer_id'])
            strategy=offer['strategy'] if role!='fallback' else 'passive'
            native.update(strategy=strategy,maxDeployBps=min(r['max_deploy_bps'],offer['max_deploy_bps']))
            if 'parameters' in b:
                if strategy!='external':raise ValueError('Reference policies choose their own parameters')
                native['parameters']=_parameters(b['parameters'],native['maxDeployBps'],r.get('lp_fee_terms'))
            elif strategy=='external':
                native['parameters']=offer['parameters']
        if a in ('quote','trade'):
            native.update(direction='quoteOut' if r['direction']=='asset_to_quote' else 'quoteIn',amount=r['trade_size'],exactInput=True)
        if a=='trade':
            minimum=_uint(b['minimum_out'],'minimum output')
            q=w['last_quote']
            if int(minimum)>int(q['amountOut']):raise ValueError('Requested minimum exceeds the last observed quote')
            native.update(minOutput=minimum,deadline=q['deadline'],quotedStateHash=q['stateHash'])
        if a=='compare':
            # Fix the workload before observing branch results. The last order asks for more
            # quote output than remaining budget; a refusal is part of the comparison.
            size=int(r['trade_size'])
            direct='quoteOut' if r['direction']=='asset_to_quote' else 'quoteIn'
            opposite='quoteIn' if direct=='quoteOut' else 'quoteOut'
            tape=[{'direction':direction,'amount':str(q),'exactInput':True}
                  for direction,q in [(direct,size),(direct,size),(opposite,size),(direct,2*size)]]
            adverse=int(m['policy']['remainingAllowance'])+size
            if max(2*size,adverse)>=2**96:raise ValueError('Comparison tape exceeds the native 96-bit order bound')
            tape.append({'direction':'quoteOut','amount':str(adverse),'exactInput':False})
            compare_id=b.get('offer_id','inventory')
            candidate=next((o for o in w['offers'] if o['id']==compare_id),None)
            if not candidate or candidate['strategy'] not in ('inventory','external') or not candidate['eligible']:
                raise ValueError('Compare an eligible inventory or external offer against the broad-range and unmanaged controls')
            native.update(action='compareOffers',role=_active_role(m),strategy='inventory' if compare_id=='inventory' else compare_id,tape=tape)
            if candidate['strategy']=='external':native['parameters']=candidate['parameters']
        if a=='provider_approval':
            _one(b['scope'],('shared_registry',),'registry scope')
            if type(b['approved']) is not bool:raise ValueError('Specify a boolean provider approval')
            _text(b['rationale'],'registry action rationale')
            native.update(action='providerApproval',provider=b['provider'],approved=b['approved'])
        if a=='claim':native['agreementId']=b['agreement_id']
        if a=='renew':
            term={'term_seconds':_number(b['term_seconds'],'service duration',600,2592000),
                  'service_budget':_uint(b['service_budget'],'service budget',zero=True)}
            selected_id=w['selection']['offer_id']
            new_id=b.get('offer_id',selected_id)
            old=next((o for o in w['offers'] if o['id']==new_id),None)
            if not old or old['id']=='self':raise ValueError('Choose a paid provider for a funded renewal')
            qualification=w.get('qualifications',{}).get(new_id)
            if qualification and qualification['offer_sha256']==old['sha256']:
                if qualification['decision']=='reject':raise Conflict('Curator rejected this offer for renewal')
            elif new_id!=selected_id and not (old['review'] and old['review']['decision']=='approve'):
                raise Conflict('A change of provider requires qualification for the current offer')
            updated=_renewal_offer(r,term,old)
            if not updated['eligible']:raise ValueError('Renewal outside approved service constraints: '+' '.join(updated['reasons']))
            # Renew the disclosed provider/standby pair under a fresh acceptance. This does not
            # silently give the prior active provider authority after a takeover.
            native.update(serviceSeconds=term['term_seconds'],serviceBudget=updated['total_price'],
                          primary=old['role'],standby='fallback',primaryBps=8000,**_native_primary(old))
            w['term']=term
            for i,entry in enumerate(w['offers']):
                w['offers'][i]=_renewal_offer(r,term,entry)
            w['selection']={'offer_id':new_id,'provider':old['role'],'standby':'fallback','terms_sha256':updated['sha256']}
        return native,None

    def _apply(self,w,b,envelope):
        m=envelope.get('market')
        if not isinstance(m,dict):raise ValueError('Native runtime did not supply a market observation')
        old=w['market'];a=b['action']
        if old and (old['networkIdentity'],old['id'],old['poolId'],old['contracts']['vault']['address'])!=(
            m['networkIdentity'],m['id'],m['poolId'],m['contracts']['vault']['address']):
            raise Conflict('Runtime market identity differs from this commission')
        if m['issuerRole']!=w['request']['issuer'] or m['config']['name']!=w['request']['title']:
            raise Conflict('Runtime market belongs to a different request')
        if a=='provision' and (m['config']['serviceBudget']!=_entry(w,w['selection']['offer_id'])['total_price'] or
                              not m['flags']['funded'] or not m['flags']['approved'] or not m['flags']['commissioned']):
            raise Conflict('Commissioned service budget, funding or registration does not match the offer')
        w['market']=m;w['service']=_project(m);w['epoch']=int(m['vault']['epoch'])
        if a not in ('refresh','quote','compare','provider_prepare'):w['last_quote']=None
        if a=='compare':
            data=envelope['result']
            if not data['restoredState']['verified'] or data['restoredState']['blockHash']!=m['blockHash']:
                raise Conflict('Comparison did not restore the original block')
            w['comparison']=_comparison(w,data,b.get('offer_id','inventory'))
        if a in ('provision','renew'):
            offer=_entry(w,w['selection']['offer_id'])
            primary=_native_primary(offer).get('primaryWallet')
            if primary:
                actual='external_'+primary
                if m.get('primaryRole')!=actual or m['roles'].get(actual,'').lower()!=primary or not any(
                    x['provider'].lower()==primary and x['role']==actual and not x['cancelled'] for x in m['service']['agreements']):
                    raise Conflict('Observed funded agreement does not name the signed provider wallet')
                w['selection']['provider']=actual
            if offer.get('provider_identity'):
                ident=offer['provider_identity']
                execution_role=w['selection']['provider']
                w['selection'].update(commercial_wallet=ident['provider_wallet'],execution_mode=ident['execution_mode'],
                                      execution_role=execution_role,execution_wallet=m['roles'][execution_role].lower())
            w['pending_roles']=[w['selection']['provider'],'fallback']
            w['status']='awaiting_acceptance';w['outage']=None
        if a in ('provider_prepare','provider_submit'):
            data=envelope['result']
            if data['providerWallet'].lower()!=b['provider_wallet']:
                raise Conflict('Native transaction identifies another provider wallet')
            if a=='provider_prepare':
                if (data['step']!=b['step'] or data['marketId']!=m['id'] or data['poolId']!=m['poolId'] or
                    data['networkIdentity']!=m['networkIdentity'] or data['sourceBlock']['hash']!=m['blockHash'] or
                    not data['rehearsal']['executable'] or envelope.get('receipts')):
                    raise Conflict('Native intent does not match the observed market, block and rehearsal')
                w.setdefault('provider_intents',{})[data['intentId']]={
                    'provider_wallet':b['provider_wallet'],'step':b['step'],'agreement_id':b.get('agreement_id'),
                    'offer_id':w['selection']['offer_id'],'epoch':w['epoch'],'consumed':False}
            else:
                entry=w['provider_intents'][b['intent_id']]
                if data['intentId']!=b['intent_id'] or entry['step']!=data['step']:
                    raise Conflict('Settled transaction differs from the prepared intent')
                receipt=data['receipt']
                signed_hash='0x'+keccak256(bytes.fromhex(b['raw_transaction'][2:])).hex()
                if (data['transactionHash']!=signed_hash or receipt['transactionHash']!=signed_hash or
                    receipt['status']!=1 or not receipt['mined'] or receipt['ephemeral'] or
                    data['executionSigner'].lower()!=b['provider_wallet'] or receipt['signer'].lower()!=b['provider_wallet'] or
                    receipt not in envelope.get('receipts',[]) or not data['rehearsal']['restoredState']['verified']):
                    raise Conflict('Canonical receipt does not confirm the exact rehearsed provider-signed transaction')
                entry['consumed']=True
            w['provider_transaction']=data
        if a in ('provider_submit','refresh') and w['status']=='awaiting_acceptance':
            for role in list(w['pending_roles']):
                if not _external_role(role):continue
                addr=m['roles'][role].lower()
                accepted=any(x['role']==role and x['provider'].lower()==addr and x['accepted'] and not x['cancelled']
                             for x in m['service']['agreements'])
                if accepted and m['vault']['operator'].lower()==addr and int(m['vault']['proposedOperator'],16)==0:
                    w['pending_roles'].remove(role)
            if not w['pending_roles']:w['status']='ready'
        if a=='accept':
            agreements=m['service']['agreements']
            if not [x for x in agreements if x['role']==b['role'] and x['accepted'] and not x['cancelled']]:
                raise Conflict('Provider did not accept an observed funded service agreement')
            w['pending_roles'].remove(b['role'])
            w['status']='awaiting_acceptance' if w['pending_roles'] else 'ready'
        if a=='launch':
            if not m['vault']['launched'] or not m['vault']['managementReady']:raise Conflict('Coverage is not active on the vault')
            w['status']='active'
        if a=='quote':w['last_quote']=envelope['result']
        if a=='replace':
            if _active_role(m)!='fallback' or old['policy']['netOutflow']!=m['policy']['netOutflow']:
                raise Conflict('Standby takeover or preservation of prior outflow is unconfirmed')
            w['outage']=None
        if a=='end':
            if int(m['vault']['operator'],16) or any(not x['cancelled'] for x in m['service']['agreements']):
                raise Conflict('End of service was not verified onchain')
            w['status']='ended';w['pending_roles']=[];w['outage']=None
        if a=='close':
            if m['vault']['positionCount'] or int(m['inventory']['totalAsset']) or int(m['inventory']['totalQuote']) or int(w['service']['refundable']):
                raise Conflict('Vault holdings or refundable escrow remain after recovery')
            w['status']='recovered'
        if w['status']=='recovered' and int(w['service']['escrow_balance'])==0 and int(w['service']['unpaid'])==0:
            w['status']='closed'


class _ConvexCommissioning(Commissioning):
    """Run the native workflow with durable, revision-checked Convex transitions."""

    def __init__(self,path,run=None,consent_check=None):
        self.path=Path(path)
        self.run,self.consent_check=run,consent_check
        self.journal=ConvexCommissionJournal(self.path)
        self.journal.import_legacy()
        self._request_locks=WeakValueDictionary()
        self._request_locks_guard=Lock()

    def list(self):
        return {'requests':list(self.journal.summaries())}

    def get(self,identifier,*,history=True):
        raw,pending=self.journal.read_state(identifier,history=history)
        if raw is None:raise KeyError('Unknown commission')
        return dict(_public(json.loads(raw)),pending_token=pending)

    def comparison(self,identifier,digest):
        if not isinstance(digest,str) or not re.fullmatch(r'[0-9a-f]{64}',digest):
            raise ValueError('Provide the comparison SHA-256')
        report=self.journal.report(identifier,digest)
        if report is None:raise KeyError('Unknown comparison for this commission')
        raw=zlib.decompress(report)
        if hashlib.sha256(raw).hexdigest()!=digest:raise ValueError('Saved comparison checksum mismatch')
        return json.loads(raw)

    @staticmethod
    def _saved(prior,digest,message='Request token already identifies different inputs'):
        if prior and prior['digest']!=digest:raise Conflict(message)
        return prior

    def create(self,body,*,history=True):
        token=_token(body);request=_request(body);digest=_hash(['create',body])
        prior=self._saved(self.journal.command(token,history=history),digest)
        if prior:return json.loads(prior['response'])
        w=_new_commission(request)
        if named_role(request['issuer']):
            from issuer_accounts import registered_issuer
            w['capital_owner']=registered_issuer(self.path,request['issuer'])
        entry=canonical(w.pop('history')[0])
        return json.loads(self.journal.create(token=token,digest=digest,identifier=w['id'],state=canonical(w),
                          response=canonical(_public(w)),title=request['title'],issuer=request['issuer'],status=w['status'],
                          entry=entry,history=history))

    def queue_result(self,operation,body):
        if operation=='commission-action':
            result=self._act(body['id'],body,provider=False,history=False)
        elif operation=='commissions':
            result=self.create(body,history=False)
        else:
            raise KeyError('Unknown queued commission operation')
        return dict(id=result['id'],revision=result['revision'],commissionNamespace=self.journal.client.namespace)

    def provider_challenge(self,body):
        fields={'id','revision','token','role','provider_wallet','execution_mode','offer'}
        if not isinstance(body,dict) or set(body)!=fields:raise ValueError('Invalid provider challenge fields')
        token=_token(body);digest=_hash(body)

        def existing():
            return self._saved(self.journal.challenge(token=token),digest,'Challenge token already identifies different terms')

        prior=existing()
        if prior:return json.loads(prior['payload'])
        raw,_=self.journal.read_state(body['id'],history=False)
        if raw is None:raise KeyError('Unknown commission')
        w=json.loads(raw)
        if type(body['revision']) is not int or w['revision']!=body['revision'] or w['status']!='requested':
            prior=existing()
            if prior:return json.loads(prior['payload'])
            raise Conflict('Request is closed or its revision has changed')
        role=_one(body['role'],('operator','operator3'),'commercial role')
        offer=_import_offer(w['request'],w['term'],role,body['offer'])
        if any(o['id']==offer['id'] for o in w['offers']):raise Conflict('Offer identifier already in use')
        ch=build_challenge(w,body,offer,_hash)
        return json.loads(self.journal.create_challenge(token=token,digest=digest,identifier=body['id'],
                          revision=w['revision'],challenge=ch['challenge_id'],expires=ch['expires_at'],payload=canonical(ch)))

    def provider_challenge_info(self,challenge_id):
        row=self.journal.challenge(challenge=challenge_id)
        if not row:raise KeyError('Unknown provider challenge')
        return json.loads(row['payload'])

    def submit_provider_offer(self,body):
        if not isinstance(body,dict) or set(body)!={'challenge_id','signature'}:raise ValueError('Supply challenge_id and signature')
        challenge_id=body['challenge_id'];sig=body['signature']
        row=self.journal.challenge(challenge=challenge_id)
        if not row:raise KeyError('Unknown provider challenge')
        ch=json.loads(row['payload'])
        recover(ch,sig)
        if row['response']:return json.loads(row['response'])
        raw,pending=self.journal.read_state(ch['id'],history=False)
        if raw is None:raise KeyError('Unknown commission')
        w=json.loads(raw)
        if (int(time.time())>=ch['expires_at'] or pending or w['status']!='requested' or
                w['revision']!=ch['revision'] or _hash(w['request'])!=ch['request_sha256']):
            prior=self.journal.challenge(challenge=challenge_id)
            if prior['response']:return json.loads(prior['response'])
            if int(time.time())>=ch['expires_at']:raise Conflict('Provider challenge expired; request a fresh challenge')
            raise Conflict('Issuer request changed or has a pending operation; request a fresh challenge')
        command,result=_bind_signed_offer(w,ch,sig)
        completed=_advance(w,command,result,[],incremental=True)
        completed.pop('proof')
        return json.loads(self.journal.submit_challenge(identifier=ch['id'],revision=ch['revision'],token=command['token'],
                          digest=_hash(ch),challenge=challenge_id,signature=sig.lower(),**completed))

    def _act(self,identifier,body,*,provider,customer=False,wallet_order=False,history=True):
        token,digest=self._action_identity(identifier,body,provider,customer,wallet_order)
        # A duplicate HTTP delivery must observe the previous attempt's journal transition
        # after native execution, including rollback, before it can run the same token again.
        with self._request_locks_guard:
            lock=self._request_locks.get((identifier,token))
            if lock is None:
                lock=Lock()
                self._request_locks[identifier,token]=lock
        with lock:
            return self._execute(identifier,body,token,digest,history=history)

    def _execute(self,identifier,body,token,digest,*,history):
        identity=dict(identifier=identifier,token=token,digest=digest)
        prior,raw,pending=self.journal.operation(**identity,history=history)
        if prior and prior['status']=='done':return json.loads(prior['response'])
        if raw is None:raise KeyError('Unknown commission')
        w=json.loads(raw)
        if type(body.get('revision')) is not int or body['revision']!=w['revision']:
            raise Conflict('Commission revision changed. Refresh before proceeding.')
        if pending and pending!=token:
            raise Conflict('Reconcile the outstanding command with its original token before another action')
        identity['revision']=w['revision']
        if not prior or prior['status']!='pending':
            native,local_result=self._prepare(w,body)
            if native is None:
                prior=self.journal.start(**identity,completed=_advance(w,body,local_result,[],incremental=True),history=history)
            else:
                self._attach_consent(w,native)
                prior=self.journal.start(**identity,prepared=dict(native=canonical(native),working=canonical(w),attempt=uuid4().hex))
        if prior['status']=='done':return json.loads(prior['response'])
        if not prior['native'] or not prior['working'] or not prior['attempt']:
            raise Conflict('Missing persisted command preparation')
        native,w=json.loads(prior['native']),json.loads(prior['working'])
        attempt=prior['attempt']
        result=self._run_native(identifier,token,native,lambda: self.journal.rollback(token=token,digest=digest,attempt=attempt))
        self._apply(w,body,result)
        completed=_advance(w,body,result.get('result',{}),result.get('receipts',[]),incremental=True)
        return json.loads(self.journal.finish(**identity,attempt=attempt,**completed,history=history))


def _parameters(p,cap,fees=None):
    if not isinstance(p,dict) or set(p)!={'lower','upper','fee','deployBps'}:
        raise ValueError('Provide lower/upper ticks, fee and deployBps')
    lower=_number(p['lower'],'lower tick',-12000,11940)
    upper=_number(p['upper'],'upper tick',-11940,12000)
    if not lower<upper or lower%60 or upper%60:raise ValueError('Imported band must be ordered and aligned to 60 ticks')
    fees=fees or {'minimum':500,'maximum':10000}
    return dict(lower=lower,upper=upper,fee=_number(p['fee'],'fee',fees['minimum'],fees['maximum']),deployBps=_number(p['deployBps'],'deploy bps',1,cap))


def _import_offer(req,term,role,body):
    fields={'id','name','author','policy','daily_price','max_deploy_bps','fee_claim','parameters'}
    if not isinstance(body,dict) or set(body)!=fields:raise ValueError('Imported offer requires ID, author, terms, price, parameters and fee claim')
    key=body['id']
    if not isinstance(key,str) or not re.fullmatch(r'custom_[a-z0-9_]{1,35}',key):
        raise ValueError('Use a distinct custom_ identifier for the imported offer')
    cap=_number(body['max_deploy_bps'],'provider deployment limit',1,9900)
    price=_uint(body['daily_price'],'daily price')
    fee_claim=_one(body['fee_claim'],('retainer','lp_fees'),'fee claim')
    params=_parameters(body['parameters'],cap,req.get('lp_fee_terms'))
    total=(int(price)*term['term_seconds']+86399)//86400
    reasons=[]
    if req['exit_right']!='issuer_recall' or req['fee_rights']!='issuer':reasons.append('This vault requires issuer-owned fee and recall rights.')
    if cap>req['max_deploy_bps']:reasons.append('The operator requests more deployment authority than the issuer allows.')
    if fee_claim!='retainer':reasons.append('The provider does not own LP fees.')
    if total>int(term['service_budget']):reasons.append('Retainers exceed the issuer budget.')
    if total*8//10==0:reasons.append('Retainer is too small to reserve a positive amount for both suppliers.')
    if req['direction']=='asset_to_quote' and int(req['flow_budget'])==0:reasons.append('Positive quote outflow is outside the zero outflow budget.')
    offer=dict(id=key,name=_text(body['name'],'provider name',100),author=_text(body['author'],'provider author',100),
               role=role,strategy='external',policy=_text(body['policy'],'external policy'),fee_claim=fee_claim,
               total_price=str(total),primary_price=str(total*8//10),standby_price=str(total-total*8//10),
               daily_price=price,term_seconds=term['term_seconds'],max_deploy_bps=cap,parameters=params,
               reasons=reasons,eligible=not reasons,authority='External author chooses bounded parameters; payment and the test execution identity bind to the declared local supplier role.',
               pricing_basis='Provider-submitted fixed quote-token retainer. Provider identity and commercial demand are unverified.')
    offer['sha256']=_hash(offer);offer['review']=None
    return offer


def _renewal_offer(req,term,old):
    if old['id'] in POLICIES:return _offer(req,term,old['id'],old['fee_claim'])
    data={k:old[k] for k in ('id','name','author','policy','daily_price','max_deploy_bps','fee_claim','parameters')}
    offer=_import_offer(req,term,old['role'],data)
    return bind_identity(offer,old['provider_identity'],renewal=True) if old.get('provider_identity') else offer



def _comparison(w,report,offer_id):
    strategies={'passive':'range',offer_id:offer_id,'unmanaged':'self'}
    observed={b['strategy'] for b in report['branches']}
    if observed!=set(strategies):raise ValueError('Missing or unexpected comparator branch')
    branches=[]
    for branch in report['branches']:
        offer=_entry(w,strategies[branch['strategy']])
        start,stop=branch['initial']['blockTimestamp'],branch['final']['blockTimestamp']
        seconds=max(0,stop-start)
        # Full term model excludes gas, off-chain service work and unknown incumbent charges.
        # Earned liabilities in the running contract remain attached to their actual payees.
        elapsed_cost=(int(offer['total_price'])*min(seconds,offer['term_seconds']))//offer['term_seconds']
        model={'elapsed_seconds':seconds,'allocated_retainer_quote':str(elapsed_cost) if offer['id']!='self' else None,
               'mode':'Prorated synthetic primary plus standby offer; unmanaged incumbent cost is unknown.'}
        branches.append({'strategy':branch['strategy'],'offer_id':offer['id'],'metrics':branch['metrics'],
                         'valuation':branch['valuation'],'pricing_model':model,'restoredState':branch['restoredState']})
    return {'tape':report['tape'],'tapeHash':report['tapeHash'],'branches':branches,
            'authorityContext':report.get('authorityContext'),
            'restoredState':report['restoredState'],'assumptions':report['assumptions'],
            'scope':('Matched hypothetical branches begin after a temporary issuer reassignment to the signed standby. The fork restores the live provider and treasury. These measurements do not evidence provider-signed execution.' if (report.get('authorityContext') or {}).get('temporaryHandover') else 'Same live-vault start and requested trades. Unmanaged carries inherited positions. Onchain service liabilities follow the contracted supplier in every branch.'),
            'market_id':w['market']['id'],'network_identity':w['market']['networkIdentity'],
            'operator_epoch':w['epoch'],'request_revision':w['revision'],'offer_digests':{k:_entry(w,k)['sha256'] for k in strategies.values()}}

def _prepare_supplier(w,b):
    market=w['market']
    common={'id','revision','token','action','role','provider_wallet'}
    wallet=b['provider_wallet']; role='external_'+wallet
    if not market or market['roles'].get(role,'').lower()!=wallet:
        raise Conflict('No funded role in this market belongs to this wallet')
    agreements=[a for a in w['service']['agreements'] if a['role']==role and a['provider'].lower()==wallet]
    if not agreements:raise Conflict('No agreement names this provider')
    offer=_entry(w,w['selection']['offer_id'])
    selected=_native_primary(offer).get('primaryWallet')==wallet
    submitting=b['action']=='provider_submit'
    if submitting:
        if set(b)!=common|{'intent_id','raw_transaction'}:raise ValueError('Supply intent_id and raw_transaction')
        intent=w.get('provider_intents',{}).get(b['intent_id'])
        if not intent or intent['provider_wallet']!=wallet or intent['consumed']:
            raise Conflict('No outstanding intent belongs to this wallet')
        if not isinstance(b['raw_transaction'],str) or not re.fullmatch('0x(?:[0-9a-fA-F]{2}){1,65536}',b['raw_transaction']):
            raise ValueError('Supply a hex-encoded signed transaction')
        step=intent['step']
        agreement_id=intent['agreement_id']
        if step!='claim' and (intent['offer_id']!=offer['id'] or intent['epoch']!=w['epoch']):
            raise Conflict('Authority changed since preparation')
    else:
        step=_one(b.get('step'),('accept_agreement','accept_mandate','operate','claim'),'provider step')
        optional={'operate':{'parameters','rationale'},'claim':{'agreement_id'}}.get(step,set())
        if not common|{'step'}<=set(b)<=common|{'step'}|optional:raise ValueError('Unexpected fields for provider step')
        agreement_id=b.get('agreement_id')
    vault=market['vault']
    if step=='claim':
        if not isinstance(agreement_id,str) or not any(str(a['id'])==agreement_id and int(a['claimable'])>0 for a in agreements):
            raise Conflict('Choose an agreement with an earned balance belonging to this wallet')
    else:
        if not selected:raise Conflict('Wallet does not own the current commissioned offer')
        if step.startswith('accept_'):
            if w['status']!='awaiting_acceptance' or role not in w['pending_roles']:raise Conflict('No outstanding acceptance')
            accepted=any(a['accepted'] for a in agreements if not a['cancelled'])
            if (step=='accept_mandate')!=accepted:raise Conflict('Sign the outstanding agreement before the mandate')
            if vault['proposedOperator'].lower()!=wallet:raise Conflict('No pending vault mandate names this wallet')
        if step=='operate' and (w['status']!='active' or w.get('outage') or market['policy']['paused']
                               or not vault['managementReady'] or vault['operator'].lower()!=wallet):
            raise Conflict('This wallet has no active operating authority')
    native={'action':'providerSubmit' if submitting else 'providerPrepare','marketId':market['id'],'providerWallet':wallet}
    if submitting:
        native.update(intentId=b['intent_id'],rawTransaction=b['raw_transaction'])
    else:
        native['step']=step
        if step=='claim':native['agreementId']=agreement_id
        if step=='operate':
            cap=min(offer['max_deploy_bps'],w['request']['max_deploy_bps'])
            native.update(maxDeployBps=cap,parameters=_parameters(b.get('parameters',offer['parameters']),cap,w['request'].get('lp_fee_terms')),
                          rationale=_text(b.get('rationale',offer['policy']),'plan rationale'))
    return native

def provider_steps(w,wallet):
    """Project only operations available to the invited wallet, including prior earned claims."""
    addr=wallet_address(wallet)
    role='external_'+addr
    base=dict(id=w['id'],revision=w['revision'],token='projection',provider_wallet=addr,role=role,action='provider_prepare')
    options=[{'step':step} for step in ('accept_agreement','accept_mandate','operate')]
    options.extend(dict(step='claim',agreement_id=str(a['id'])) for a in w['service']['agreements']
                   if a['role']==role and int(a['claimable'])>0)
    allowed=[]
    for option in options:
        try:_prepare_supplier(w,dict(base,**option))
        except (ValueError,Conflict):continue
        allowed.append(option)
    return allowed
