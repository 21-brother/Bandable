import io,tarfile,os,tempfile,subprocess,hashlib,json,http.client,time,shutil,sqlite3
from pathlib import Path
from build import verify,ARCH
def client(path,data=None,headers={},expected=200):
    con=http.client.HTTPConnection('127.0.0.1',18377,timeout=5)
    h={'Origin':'https://music.example.com','X-Riffroom':'1',**headers}
    if data is not None:path='/api/v1'+path
    con.request('GET' if data is None else 'POST',path,data if data is None or isinstance(data,bytes) else json.dumps(data),h)
    r=con.getresponse()
    body=r.read()
    assert r.status==expected,(path,r.status,body[:120])
    if expected!=200:return
    return (json.loads(body),r.getheader('Set-Cookie')) if data is not None else body
def run(arch):
    version=json.loads(Path('package.json').read_text())['version']
    pkg=Path('dist/fnOS')/f'Riffroom-{version}-fnOS-{arch}.fpk'
    if not pkg.exists():pkg=pkg.parent/version/pkg.name
    verify(pkg,arch)
    with tempfile.TemporaryDirectory(dir='.') as tmp:
        app=Path(tmp).resolve()
        with tarfile.open(pkg) as outer,tarfile.open(fileobj=io.BytesIO(outer.extractfile('app.tgz').read())) as inner:
            inner.extractall(app,filter='data')
        expected={k:hashlib.sha256(k.read_bytes()).hexdigest() for k in app.rglob('*') if k.is_file() and k.name!='node'}
        old=Path('dist/fnOS/0.19.0')/f'Riffroom-0.19.0-fnOS-{arch}.fpk'
        previous=app/'previous'
        if old.is_file():
            print('Testing upgrade from',old,flush=True)
            with tarfile.open(old) as outer,tarfile.open(fileobj=io.BytesIO(outer.extractfile('app.tgz').read())) as inner:
                inner.extractall(previous,filter='data')
        db=app/'data/riffroom.sqlite'
        destination=app/'new data'
        destination.mkdir()
        for i in (-1,0,1,2,3,4):
            password='Test'+os.path.basename(tmp)
            if i==0:
                # Seed a private fixture to check login without weakening the production CAPTCHA.
                digest=hashlib.scrypt(password.encode(),salt=b'fixture',n=32768,r=8,p=3,maxmem=64*1024*1024,dklen=64)
                fixture=sqlite3.connect(db)
                fixture.execute("INSERT INTO users VALUES(?,'test','fixture',?)",('a'*36,digest))
                fixture.commit()
                fixture.close()
            env={**os.environ,'RIFFROOM_SUPER_ADMIN_IDS':'a'*36,'RIFFROOM_DB':str(db),'RIFFROOM_PORT':'18377','RIFFROOM_ORIGIN':'https://music.example.com'}
            if i<0:env.update(RIFFROOM_ORIGIN='')
            if i==3:
                import shutil
                copied=app/'bandableData'
                shutil.copytree(destination/'Riffroom',copied/'Riffroom')
                destination=copied
            if i>0:
                env.pop('RIFFROOM_DB')
                env.update(RIFFROOM_FNOS_STATE=str(db.parent),TRIM_DATA_ACCESSIBLE_PATHS=str(destination))
                (db.parent/'data-request').write_text(('custom\n'+str(destination)+'\n') if i in (1,3) else 'keep\n\n',encoding='utf8',newline='\n')
            legacy=i<=0 and previous.is_dir()
            server=subprocess.Popen(['node','api.mjs'],cwd=previous if legacy else app,env=env,stdout=subprocess.DEVNULL)
            try:
                subprocess.run(['node','probe.cjs'],cwd=app,check=True,timeout=12)
                assert server.poll() is None and db.is_file()
                if i>0:
                    active=json.loads((db.parent/'data-root.json').read_bytes())
                    assert Path(active['root'])==destination/'Riffroom'
                    assert (destination/'Riffroom/database/riffroom.sqlite').is_file()
                    assert (destination/'Riffroom/storage/.riffroom-store').read_bytes()==(db.parent/'storage/.riffroom-store').read_bytes()
                health=json.loads(client('/healthz'))
                assert health['release']==('0.19.0' if legacy else version) and health['platformControls']
                assert b'http://127.0.0.1:18377' in client('/')
                if i<0:
                    assert not json.loads(client('/healthz'))['ready']
                    client('/hub/home',{},expected=403)
                    continue
                catalog=client('/hub/catalog',{})[0]['items']
                assert len(catalog)==(0 if i==0 else 8)
                if catalog:
                    assert client('/hub/catalog',{'q':catalog[0]['title'],'facets':True})[0]['items'][0]['id']==catalog[0]['id']
                assert not any(x['id']=='zaijian-jieke' for x in catalog)
                assert client('/rooms/info',{})[0]['publicOrigin']=='https://music.example.com'
                assert client('/rooms/create',{'name':'试用'})[0]['id']
                assert client('/hub/captcha',{})[0]['image'].startswith('data:image/png;base64,')
                client('/hub/register',dict(name='reject',password=password),expected=400)
                auth,cookie=client('/hub/login',dict(name='test',password=password))
                h={'Cookie':cookie.split(';')[0]}
                if not legacy:
                    client('/api/v1/hub/monitor',expected=401)
                    panel=client('/api/v1/hub/monitor',headers=h)
                    assert b'hub/login' in panel and b'P99' in panel and b'hub/catalog' in panel
                if i==1:
                    client('/hub/startup-publish',dict(account='a'*36,title='after migration',body='test',previous=None),h)
                if i==2:
                    assert client('/hub/home',{})[0]['startupNote']['title']=='after migration'
                if not i:
                    pack=json.loads(Path('dist/library/Riffroom-Library.riffpack').read_bytes())
                    next(item for item in pack['items'] if item['id']=='train')['difficulty']=0
                    data=json.dumps(pack).encode()
                    headers={**h,'X-Score':json.dumps(dict(preview=False,publish=True,confirmed=True))}
                    result=client('/hub/catalog-import',data,headers)[0]
                    assert result['added']==9 and result['published']==8 and result['autoRated']>=1
                    assert client('/hub/catalog',{'id':'train'})[0]['items'][0]['difficulty'] in range(1,6)
                    assert client('/hub/catalog-import',data,headers)[0]['skipped']==9
                    row=client('/hub/catalog-admin',{'id':'train'},h)[0]['items'][0]
                    assert row['rating']['mode']=='auto'
                    task=client('/hub/catalog-regrade',dict(account='a'*36,scope='selected',items=[dict(id='train',revision=row['revision'])]),h)[0]
                    assert task['total']==1
                    for _ in range(70):
                        if not task['running']:break
                        time.sleep(.1)
                        task=client('/hub/catalog-rating-status',{},h)[0]
                    assert task['done']==1 and task['failed']==0
                    band=client('/hub/create',{'name':'My Band'},h)[0]['id']
                    client('/hub/add',{'band':band,'id':'train'},h)
                    client('/hub/setlist',{'band':band,'previous':[],'songs':['train']},h)
                    client('/hub/post',{'band':band,'part':'Bass','mode':'线上','body':'test'},h)
                    assert json.loads(client('/healthz'))['ready']
                    assert not client('/hub/board',{})[0]['items']
                    post=client('/hub/admin',{'kind':'post'},h)[0]['items'][0]
                    assert post['state']=='pending'
                    client('/hub/moderate',{**post,'kind':'post','target':post['id'],'previous':'pending','decision':'approved','reason':'确认'},h)
                    account={'account':'a'*36}
                    batch=client('/hub/signup-generate',{**account,'count':2},h)[0]
                    assert len(batch['codes'])==2
                    client('/hub/signup-revoke',{**account,'batch':batch['items'][0]['batch']},h)
                    client('/hub/room-policy',{**account,'version':1,'enabled':False},h)
                    client('/rooms/create',{'name':'试用'},expected=403)
                    client('/hub/room-policy',{**account,'version':2,'enabled':True},h)
                else:
                    assert client('/hub/signup-admin',{'account':'a'*36},h)[0]['totals']['revoked']==2
                    client('/index.html',expected=404)
                    client('/app.js',expected=404)
                    client('/hub/home',{},headers={'Origin':'https://other.example.com'},expected=403)
                home=client('/hub/home',{},h)[0]
                assert home['me']['role']=='super' and home['me']['quota']==100*1048576
                assert client('/hub/quota-defaults',{'account':'a'*36},h)[0]['member']==20
                assert home['teams'] and home['bands'][0]['name']=='My Band'
                assert home['bands'][0]['setlist']==['train']
                summary=client('/hub/home',{'summary':True},h)[0]['bands'][0]
                assert 'songs' not in summary and summary['songCount']==1
                assert client('/hub/band-songs',{'band':summary['id']},h)[0]['setlist']==['train']
                assert client('/hub/board',{})[0]['items'][0]['part']=='Bass'
            finally:
                server.terminate()
                server.wait(timeout=10)
        print('PASS',arch,'API only, direct API, origin validation, empty install, separate import, dedup, rooms, registration, data migration, restart and SQLite login')
        return {k.relative_to(app):v for k,v in expected.items()}
assert run('x64')==run('arm64')
print('Verified matching application files')
