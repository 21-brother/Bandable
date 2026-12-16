"""Run each packaged web client with host Node. No production changes or login required."""
from build_web import ARCH, NAME, OUT, VERSION
import gzip
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

def run(arch):
    pkg=OUT/f'{NAME}-{arch}.fpk'
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        root=Path(tmp)
        with tarfile.open(pkg) as outer,tarfile.open(fileobj=io.BytesIO(outer.extractfile('app.tgz').read())) as inner:
            inner.extractall(root,filter='data')
        files={k.relative_to(root).as_posix():hashlib.sha256(k.read_bytes()).hexdigest()
               for k in root.rglob('*') if k.is_file() and k.name!='node'}
        defaults=json.loads((root/'defaults.json').read_bytes())
        def fetch(path,code=200,method='GET',**headers):
            h=http.client.HTTPConnection('127.0.0.1',port,timeout=6)
            h.request(method,path,headers=headers)
            resp=h.getresponse()
            data=resp.read()
            h.close()
            assert resp.status==code,(path,code,resp.status)
            return data,resp
        for override in (False,True):
            public='https://api.example.org:15443' if override else defaults['BACKEND_ORIGIN']
            lan='https://lan.example.org' if override else defaults['LAN_BACKEND_ORIGIN']
            env={**os.environ,'WEB_PORT':'0','BACKEND_ORIGIN':public+'/' if override else '',
                 'LAN_BACKEND_ORIGIN':lan if override else ''}
            proc=subprocess.Popen(['node','server.mjs'],cwd=root,env=env,stdout=subprocess.PIPE)
            try:
                port=int(proc.stdout.readline().split()[-1])
                assert json.loads(fetch('/healthz')[0])==dict(version=VERSION,service='bandable-web',ready=True)
                for path,base in (('/api/config',public),('/api/config?backend=lan',lan)):
                    raw,res=fetch(path)
                    cfg=json.loads(raw)
                    assert cfg['apiBase']==base+'/api/v1' and cfg['mode']=='direct' and cfg['apiVersion']==1
                    assert (cfg.get('backend')=='lan')==('?' in path)
                    assert res.getheader('cache-control')=='no-store'
                for path in ('/api/config?backend=bad','/api/v1/hub/home','/server.mjs','/../defaults.json',
                             '/%2e%2e/server.mjs','/config/privilege','/.env','/bin/node'):
                    fetch(path,404)
                fetch('/api/v1/hub/login',405,'POST')
                html=fetch('/')[0]
                assert html==fetch('/lan')[0]==fetch('/lan/')[0]
                assert VERSION.encode() in html and b'__WEB_VERSION__' not in html
                assert json.loads(fetch('/release.json')[0])['target']=='fnos'
                assets=re.findall(r'(?:src|href)="(/static/[^"]+)"',html.decode())
                assert any('/app-' in key for key in assets)
                for path in assets:
                    body,res=fetch(path,**{'Accept-Encoding':'gzip, deflate'})
                    assert 'immutable' in res.getheader('cache-control')
                    assert res.getheader('content-encoding')=='gzip'
                    assert gzip.decompress(body)==fetch(path)[0]
                    assert not fetch(path,304,**{'If-None-Match':res.getheader('etag')})[0]
                    assert not fetch(path,200,'HEAD')[0]
                for path in ['/alpha/dist/alphaTab.min.js','/alpha/dist/soundfont/sonivox.sf2',
                             '/alpha/dist/font/Bravura.woff2','/key-worker.js','/augnet-key.bin?v=test']:
                    assert len(fetch(path)[0])>100
                assert any(p.startswith('public/static/score-engine-') for p in files)
            finally:
                proc.terminate()
                proc.wait(timeout=8)
        print('PASS',arch,'entry points, config, gzip, cache, reader assets and backend isolation',flush=True)
        return files

if __name__=='__main__':
    assert run('x64')==run('arm64')
    print('PASS matching web resources')
