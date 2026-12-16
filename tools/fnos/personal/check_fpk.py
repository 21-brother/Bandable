"""Run regression tests using payloads extracted from the actual unsigned packages."""
import io, json, subprocess, sys, tarfile, tempfile, hashlib
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from build_personal import OUT, VERSION, NAME, ARCH, WEB

hashes={}
for arch in ARCH:
    pkg=OUT/f'{NAME}-{arch}.fpk'
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        target=Path(temp)
        with tarfile.open(pkg) as outer:
            with tarfile.open(fileobj=io.BytesIO(outer.extractfile('app.tgz').read())) as inner:
                for member in inner:
                    if not member.isfile() or member.name.startswith('bin/'):
                        continue
                    inner.extract(member,target,filter='data')
                    payload=(target/member.name).read_bytes()
                    digest=hashlib.sha256(payload).hexdigest()
                    assert hashes.setdefault(member.name,digest)==digest,member.name
        for name in ('server.mjs','proxy.mjs','gateway.mjs','probe.cjs'):
            assert (target/name).read_bytes()==(WEB/name).read_bytes()
            subprocess.run(['node','--check',target/name],check=True)
        assert json.loads((target/'public/release.json').read_text())['tag']=='v'+VERSION
        subprocess.run(['node',WEB/'test.mjs',str(target)],check=True)
        print('Package smoke OK',pkg.name,len(hashes),'files',flush=True)
