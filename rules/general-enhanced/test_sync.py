import unittest
from unittest.mock import patch
import yaml
import sync


class TestSync(unittest.TestCase):
    def test_comments(self):
        for comment in (' # header', '\n# group'):
            self.assertEqual(sync.parse_blocks('real_ip_domains:' + comment + '\n  - time.apple.com'), ['time.apple.com'])

    def test_surge(self):
        self.assertEqual(sync.parse_blocks('always-real-ip = %INSERT% a.com, b.net'), ['a.com', 'b.net'])

    def test_empty_sources(self):
        responses = iter([sync.OUT.read_text()])
        with patch.object(sync, 'fetch', lambda url: next(responses, 'name: empty')), patch('time.sleep'):
            domains, valid, total = sync.collect()
        self.assertEqual(valid, 1)
        with self.assertRaisesRegex(SystemExit, '有效上游'):
            sync.validate(domains, valid, total)

    def test_core(self):
        with patch.object(sync, 'fetch', return_value=''), patch('time.sleep'):
            domains, valid, total = sync.collect()
        self.assertEqual(set(domains), sync.CORE)
        self.assertEqual(valid, 0)

    def test_delta(self):
        old = yaml.safe_load(sync.OUT.read_text())['real_ip_domains']
        for removed, added in [(0, 26), (16, 0), (14, 18)]:
            changed = set(old[len(old)*removed//100:])
            changed.update(f'host{index}.test' for index in range(len(old)*added//100+1))
            with self.assertRaisesRegex(SystemExit, '变化超限'):
                sync.validate(changed, 22, 23)

    def test_rules(self):
        rules = yaml.safe_load(sync.OUT.read_text())['rules']
        exceptions = [rule['and']['match'] for rule in rules if 'and' in rule]
        self.assertEqual(len(exceptions), 4)
        for conditions in exceptions:
            self.assertIn({'protocol': {'match': 'tcp'}}, conditions)
            self.assertIn({'dest_port': {'match': '80,8080'}}, conditions)


if __name__ == '__main__':
    unittest.main(buffer=True)
