import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('patch_driver', ROOT / 'build/apply-patches.py')
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)

class Patches(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='schauto-patcher-test-')
        self.base = Path(self.temp.name)
        self.src, self.repo = self.base / 'source', self.base / 'framework'
        (self.src / 'chrome').mkdir(parents=True)
        (self.src / 'chrome/VERSION').write_text('MAJOR=158\nMINOR=0\nBUILD=8127\nPATCH=88\n')
        (self.repo / 'build').mkdir(parents=True)
        (self.repo / 'chromium-patches').mkdir()
        (self.repo / 'chromium-version.json').write_bytes((ROOT / 'chromium-version.json').read_bytes())
        self.ops = [dict(path='sample.cc', before='ORIGINAL', after='PATCHED')]
        (self.src / 'sample.cc').write_text('ORIGINAL\n')
        (self.repo / 'build/patches158.json').write_text(json.dumps(self.ops))
        (self.repo / 'build/patch-bases.json').write_text(json.dumps({'sample.cc':hashlib.sha256(b'ORIGINAL\n').hexdigest()}))
        for name in ['fingerprint_toolkit.h','fingerprint_toolkit.cc']:
            (self.repo / 'chromium-patches' / name).write_text('// fixture, not a working native hook\n')
    def tearDown(self):
        self.temp.cleanup()
    def test_check_apply_and_idempotence(self):
        driver.apply(self.src,self.repo,True)
        self.assertEqual((self.src/'sample.cc').read_text(),'ORIGINAL\n')
        first=driver.apply(self.src,self.repo)
        second=driver.apply(self.src,self.repo)
        self.assertEqual(first,second)
        self.assertEqual((self.src/'sample.cc').read_text(),'PATCHED\n')
    def test_partial_or_modified_source_never_overwritten(self):
        (self.src/'sample.cc').write_text('user changes\n')
        with self.assertRaisesRegex(ValueError,'hash mismatch'): driver.apply(self.src,self.repo)
        self.assertEqual((self.src/'sample.cc').read_text(),'user changes\n')
        self.assertFalse((self.src/'.schauto-patch-state.json').exists())
    def test_wrong_version_and_anchor_fail_before_any_mutation(self):
        (self.src/'chrome/VERSION').write_text('MAJOR=148\nMINOR=0\nBUILD=7775\nPATCH=0\n')
        with self.assertRaisesRegex(ValueError,'Expected Chromium'): driver.apply(self.src,self.repo)
        (self.src/'chrome/VERSION').write_text('MAJOR=158\nMINOR=0\nBUILD=8127\nPATCH=88\n')
        self.ops[0]['before']='missing'
        (self.repo/'build/patches158.json').write_text(json.dumps(self.ops))
        with self.assertRaisesRegex(ValueError,'anchor'): driver.apply(self.src,self.repo)
        self.assertEqual((self.src/'sample.cc').read_text(),'ORIGINAL\n')
    def test_post_apply_edits_are_preserved(self):
        driver.apply(self.src,self.repo)
        (self.src/'sample.cc').write_text('later user edit')
        with self.assertRaisesRegex(ValueError,'subsequently modified'): driver.apply(self.src,self.repo)

if __name__=='__main__': unittest.main()
