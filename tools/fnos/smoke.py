import io,tarfile,os,tempfile,subprocess,hashlib,json,http.client,time,shutil
from pathlib import Path
from build import verify,ARCH
def client(path,data=None,headers={},expected=200):
    con=http.client.HTTPConnection('127.0.0.1',18377,timeout=5)
    h={'Origin':'https://music.example.com','X-Riffroom':'1',**headers}
    if data is not None:path='/api/v1'+path
    con.request('GET' if data is None else 'POST',path,None if data is None else json.dumps(data),h)
    r=con.getresponse()
    body=r.read()
    assert r.status==expected,(path,r.status,body[:120])
    if expected!=200:return
    return (json.loads(body),r.getheader('Set-Cookie')) if data is not None else body
def run(arch):
    version=json.loads(Path('package.json').read_text())['version']
    pkg=Path('dist/fnOS')/f'Riffroom-{version}-fnOS-{arch}.fpk'
    verify(pkg,arch)
    with tempfile.TemporaryDirectory(dir='.') as tmp:
        app=Path(tmp).resolve()
        with tarfile.open(pkg) as outer,tarfile.open(fileobj=io.BytesIO(outer.extractfile('app.tgz').read())) as inner:
            inner.extractall(app,filter='data')
        expected={k:hashlib.sha256(k.read_bytes()).hexdigest() for k in app.rglob('*') if k.is_file() and k.name!='node'}
        db=app/'data/test.sqlite'
        for i in (-1,0,1):
            env={**os.environ,'RIFFROOM_DB':str(db),'RIFFROOM_PORT':'18377','RIFFROOM_ORIGIN':'https://music.example.com'}
            if i<0:env.update(RIFFROOM_ORIGIN='')
            server=subprocess.Popen(['node','api.mjs'],cwd=app,env=env,stdout=subprocess.DEVNULL)
            try:
                subprocess.run(['node','probe.cjs'],cwd=app,check=True,timeout=12)
                assert server.poll() is None and db.is_file()
                assert b'http://127.0.0.1:18377' in client('/')
                if i<0:
                    assert not json.loads(client('/healthz'))['ready']
                    client('/hub/home',{},expected=403)
                    continue
                assert client('/rooms/info',{})[0]['publicOrigin']=='https://music.example.com'
                assert client('/rooms/create',{'name':'试用'})[0]['id']
                auth,cookie=client('/hub/'+('login' if i else 'register'),dict(name='test',password='Test'+os.path.basename(tmp)))
                h={'Cookie':cookie.split(';')[0]}
                if not i:
                    client('/hub/create',{'name':'My Band'},h)
                    assert json.loads(client('/healthz'))['ready']
                    client('/index.html',expected=404)
                    client('/app.js',expected=404)
                    client('/hub/home',{},headers={'Origin':'https://other.example.com'},expected=403)
                assert client('/hub/home',{},h)[0]['bands'][0]['name']=='My Band'
            finally:
                server.terminate()
                server.wait(timeout=10)
        print('PASS',arch,'API only, direct API, origin validation, rooms, registration, restart and SQLite login')
        return {k.relative_to(app):v for k,v in expected.items()}
assert run('x64')==run('arm64')
print('Verified matching application files')
