"""Build unsigned native fnOS packages. Python 3.10+, Pillow, fnpack 1.3.4."""
import argparse, hashlib, io, json, os, re, shutil, subprocess, tarfile, tempfile
from pathlib import Path
from PIL import Image, ImageDraw
HERE=Path(__file__).resolve().parent
NODE='24.24.0'
ARCH={
 'x64':('x86',62,'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17'),
 'arm64':('arm',183,'1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31')}
def write(path,data):
    path.parent.mkdir(exist_ok=True,parents=True)
    if not isinstance(data,str): data=json.dumps(data,ensure_ascii=False,indent=2)
    path.write_bytes((data.strip()+'\n').encode())
def logo(d):
    # Render the five bars and indigo gradient in web/studio.css at both fnOS sizes.
    img=Image.new('RGBA',(768,768))
    mask=Image.new('L',img.size)
    ImageDraw.Draw(mask).rounded_rectangle((0,0,767,767),183,fill=255)
    brush=ImageDraw.Draw(img)
    for y in range(1536):
        t=y/1535
        brush.line((0,y,y,0),fill=tuple(round(a*(1-t)+b*t) for a,b in zip((105,123,255),(55,73,209))),width=3)
    img.putalpha(mask)
    for i,h in enumerate([8,17,23,14,8]):
        x=384+(i-2)*116
        brush.rounded_rectangle((x-32,384-h*10,x+32,384+h*10),32,fill='white')
    for size in (64,256):
        path=d/('ICON.PNG' if size==64 else 'ICON_256.PNG')
        img.resize((size,size),Image.Resampling.LANCZOS).save(path)
        shutil.copyfile(path,d/f'app/ui/images/icon_{size}.png')
def metadata(d,platform,version):
    write(d/'manifest',f"""appname=riffroom
version={version}
display_name=弦集后端 Riffroom API
desc=账号、歌单、乐队及排练室 API。独立部署前端后，在设置中填写允许访问的网页地址。
platform={platform}
source=thirdparty
maintainer=Riffroom
distributor=Riffroom
desktop_uidir=ui
desktop_applaunchname=riffroom.Application
service_port=18377
checkport=true
ctl_stop=true
disable_authorization_path=true""")
    write(d/'config/privilege',{'defaults':{'run-as':'package'}})
    write(d/'config/resource',{})
    write(d/'app/ui/config',{'.url':{'riffroom.Application':dict(title='弦集后端',icon='images/icon_{0}.png',
          type='url',protocol='http',port='18377',url='/',allUsers=True)}})
    write(d/'wizard/config',[dict(stepTitle='弦集连接设置',items=[
        dict(type='tips',helpText='可先留空。启动后点击应用图标查看后端状态，接入时再填写网页允许访问的网页地址并重启。'),
        dict(type='text',field='wizard_frontend',label='网页地址（填 https://bandable.example.com）',
             rules=[dict(pattern=r'^(https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?|)$',message='请输入 HTTPS 域名和可选端口，不含路径')]),
        dict(type='tips',helpText='仅在已有 TURN 中继服务时填写以下两项，否则留空。请限制服务访问范围。'),
        dict(type='text',field='wizard_turn_url',label='TURN 地址（多个用英文逗号隔开）'),
        dict(type='password',field='wizard_turn_secret',label='TURN 共享密钥（选填）')])])
    for cmd in (d/'cmd').iterdir():
        if cmd.is_file() and not cmd.name.startswith('.'):
            write(cmd,(HERE/'main').read_text(encoding='utf8') if cmd.name=='main' else '#!/bin/sh\nexit 0')
    logo(d)
def payload(repo,d,arch,cache):
    a=d/'app'
    for name in ['api.mjs','sidecar.mjs','rooms.mjs','hub.mjs']:
        shutil.copyfile(repo/name,a/name)
    shutil.copyfile(HERE/'probe.cjs',a/'probe.cjs')
    archive=cache/f'node-{arch}.tar.xz'
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=ARCH[arch][2]:
        raise ValueError(f'Unexpected Node archive SHA256: {archive}')
    (a/'bin').mkdir()
    with tarfile.open(archive,'r|xz') as f:
        wanted={'bin/node','LICENSE'}
        for m in f:
            if not m.isfile(): continue
            rel=m.name.partition('/')[2]
            if rel in wanted:
                with (a/('bin/node' if rel=='bin/node' else 'bin/LICENSE')).open('wb') as out:
                    shutil.copyfileobj(f.extractfile(m),out)
                wanted.remove(rel)
                if not wanted:break
        assert not wanted
    (a/'bin/node').chmod(0o755)
def add(t,m,data,inner):
    # Windows tar records 0666 even for shell scripts and the Linux executable.
    m.uid=m.gid=0
    m.uname=m.gname='root'
    m.mode=0o755 if (m.isdir() or (m.name=='bin/node' if inner else m.name.startswith('cmd/'))) else 0o644
    if data is not None:m.size=len(data)
    t.addfile(m,None if data is None else io.BytesIO(data))
def normalize(raw,out):
    with tarfile.open(raw) as package:
        inner=package.extractfile('app.tgz').read()
        manifest=package.extractfile('manifest').read().replace(b'\r\n',b'\n')
        old=hashlib.md5(inner).hexdigest().encode()
        assert old in manifest
        target=io.BytesIO()
        with tarfile.open(fileobj=io.BytesIO(inner)) as src,tarfile.open(fileobj=target,mode='w:gz',compresslevel=5) as dst:
            for m in src:
                if not m.name.endswith('.DS_Store'):
                    add(dst,m,src.extractfile(m).read() if m.isfile() else None,True)
        inner=target.getvalue()
        manifest=manifest.replace(old,hashlib.md5(inner).hexdigest().encode())
        replacements={'app.tgz':inner,'manifest':manifest}
        with tarfile.open(out,'w:gz',compresslevel=2) as dst:
            for m in package:
                if m.name.endswith('.DS_Store'):continue
                if m.name in replacements: data=replacements[m.name]
                else:data=package.extractfile(m).read() if m.isfile() else None
                add(dst,m,data,False)
def verify(out,arch):
    with tarfile.open(out) as f:
        inner=f.extractfile('app.tgz').read()
        manifest=f.extractfile('manifest').read().decode()
        assert re.search(r'checksum\s*=\s*'+hashlib.md5(inner).hexdigest(),manifest)
        assert re.search(r'platform\s*=\s*'+ARCH[arch][0]+r'\s',manifest)
        for m in f:
            if m.name.startswith('cmd/') and m.isfile():
                assert m.mode==0o755 and f.extractfile(m).read().startswith(b'#!/bin/sh\n')
        for name in ('wizard/config','config/privilege','config/resource'):json.load(f.extractfile(name))
    with tarfile.open(fileobj=io.BytesIO(inner)) as f:
        assert f.getmember('bin/node').mode==0o755
        elf=f.extractfile('bin/node').read(20)
        assert elf[:6]==b'\x7fELF\x02\x01' and int.from_bytes(elf[18:20],'little')==ARCH[arch][1]
        assert not any('sqlite' in n or n.startswith(('work/','test/','/')) or '..' in Path(n).parts for n in f.getnames())
        assert json.load(f.extractfile('ui/config'))['.url']['riffroom.Application']['port']=='18377'
        assert not any(n.startswith(('web/','node_modules/')) for n in f.getnames())
        for name in ('probe.cjs','api.mjs','sidecar.mjs','rooms.mjs','hub.mjs','bin/LICENSE'):
            assert f.getmember(name).size>0
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--repo',type=Path,default=HERE.parents[1])
    parser.add_argument('--fnpack',required=True,type=Path)
    parser.add_argument('--cache',required=True,type=Path)
    parser.add_argument('--output',type=Path,default=HERE/'outputs')
    opt=parser.parse_args()
    repo=opt.repo.resolve()
    version=json.loads((repo/'package.json').read_text(encoding='utf8'))['version']
    output=opt.output.resolve()
    output.mkdir(exist_ok=True,parents=True)
    sums=[]
    for arch,(platform,_,_) in ARCH.items():
        with tempfile.TemporaryDirectory(dir=output) as tmp:
            fn=str(opt.fnpack.resolve())
            d=Path(tmp)/'riffroom'
            subprocess.run([fn,'create','riffroom'],cwd=tmp,check=True,stdout=subprocess.DEVNULL)
            metadata(d,platform,version)
            payload(repo,d,arch,opt.cache)
            subprocess.run([fn,'build','--nosign'],cwd=d,check=True)
            out=output/f'Riffroom-{version}-fnOS-{arch}.fpk'
            normalize(d/'riffroom.fpk',out)
            verify(out,arch)
            sums.append(hashlib.sha256(out.read_bytes()).hexdigest()+'  '+out.name)
            print('Verified',out,out.stat().st_size,flush=True)
    write(output/'SHA256SUMS.txt','\n'.join(sums))
