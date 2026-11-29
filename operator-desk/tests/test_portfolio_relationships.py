from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from commission_portfolio import relationship_summary


class PortfolioRelationships(unittest.TestCase):
    def test_shared_standby_pointer_and_historical_handover(self):
        primary, standby = '0x' + 'a' * 40, '0x' + 'b' * 40
        agreements = [
            {'id': '0', 'provider': primary, 'accepted': True, 'covers': False, 'cancelled': True},
            {'id': '1', 'provider': standby, 'accepted': True, 'covers': False, 'cancelled': True},
        ]
        state = {'market': {'networkIdentity': 'local-A', 'vault': {'fallback': standby}},
                 'service': {'agreements': agreements}, 'history': [
            {'revision': 13, 'action': 'outage', 'block': 45},
            {'revision': 14, 'action': 'replace', 'block': 46,
             'result': {'previousOperator': primary, 'currentOperator': standby}},
            {'revision': 20, 'action': 'close'},
            {'revision': 21, 'action': 'claim', 'result': {'agreementId': '1'}},
            {'revision': 22, 'action': 'claim', 'result': {'agreementId': '0'}},
        ]}
        closed = relationship_summary(state)
        self.assertIsNone(closed['investigation']['payment'], 'A claim command alone does not prove a payment.')
        roles = next(p['roles'] for p in closed['providers'] if p['address'] == standby)
        self.assertIn('Activated at handover', roles)
        self.assertNotIn('Accepted standby', roles)
        agreements[1].update(covers=True, cancelled=False)
        self.assertIn('Accepted standby', relationship_summary(state)['providers'][1]['roles'])

    def test_unfunded_request_has_desk_activity_and_no_deployed_provider(self):
        summary = relationship_summary({'service': {}, 'history': [{'action': 'create', 'revision': 1}]})
        self.assertEqual(summary['providers'], [])
        self.assertEqual(summary['activity'][0]['action'], 'create')
        self.assertIsNone(summary['investigation'])
