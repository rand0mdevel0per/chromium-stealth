import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('packager',ROOT/'build/package-browser.py')
packager=importlib.util.module_from_spec(spec);spec.loader.exec_module(packager)

class Packaging(unittest.TestCase):
    def fixture(self,base,target):
        # Synthetic unit-test inputs, never presented as a genuine native verification.
        config=json.loads((ROOT/'chromium-version.json').read_text())
        src=base/'src';out=src/'out/Release';out.mkdir(parents=True)
        (src/'LICENSE').write_text('license fixture')
        (src/'fixture.cc').write_text('// synthetic source fixture')
        state={key:config[key] for key in ['version','sourceCommit','patchSet']}
        state['files']={'fixture.cc':packager.sha(src/'fixture.cc')}
        (src/'.schauto-patch-state.json').write_text(json.dumps(state))
        executable=config['platforms'][target]['executable']
        names=[executable,'resources.pak','icudtl.dat','chrome.dll' if target=='win32-x64' else 'libEGL.so']
        for name in names:(out/name).write_text('fixture '+name)
        deps=base/'deps';(out/'gen').mkdir();(out/'gen/devtools.js').write_text('build only')
        deps.write_text('\n'.join(names + ['gen/devtools.js']))
        engine='chrome.dll' if target=='win32-x64' else executable
        proof={key:config[key] for key in ['version','sourceCommit','patchSet']}
        proof.update(executableSha256=packager.sha(out/executable),engineSha256=packager.sha(out/engine),capabilities=['canvas-readback','webgl'])
        verification=base/'verification.json';verification.write_text(json.dumps(proof))
        return src,out,deps,verification,base/'dist'
    def test_both_platforms_include_all_dependencies_and_hashes(self):
        for target in ['linux-x64','win32-x64']:
            with self.subTest(target=target),tempfile.TemporaryDirectory() as directory:
                args=self.fixture(Path(directory),target)
                packager.package(*args,target)
                archive=next(args[-1].glob('*.zip'))
                manifest=json.loads(archive.with_suffix('.zip.json').read_text())
                with zipfile.ZipFile(archive) as z:
                    self.assertEqual(set(z.namelist()),set(manifest['files']))
                    self.assertIn('icudtl.dat',z.namelist())
                    self.assertNotIn('gen/devtools.js',z.namelist())
                if target=='win32-x64':self.assertIn('chrome.dll',manifest['files'])
    def test_stale_verification_or_missing_dependency_refuses_packaging(self):
        with tempfile.TemporaryDirectory() as directory:
            args=self.fixture(Path(directory),'win32-x64')
            (args[1]/'chrome.dll').write_text('different engine')
            with self.assertRaisesRegex(ValueError,'engine binary'):packager.package(*args,'win32-x64')
        with tempfile.TemporaryDirectory() as directory:
            args=self.fixture(Path(directory),'linux-x64')
            args[2].write_text(args[2].read_text()+'\nmissing.so')
            with self.assertRaisesRegex(ValueError,'Missing runtime'):packager.package(*args,'linux-x64')

if __name__=='__main__':unittest.main()
