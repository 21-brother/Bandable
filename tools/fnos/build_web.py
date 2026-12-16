"""Build the independently installable fnOS web client with a private Node runtime."""
import argparse
import hashlib
import io
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from build import ARCH, HERE, logo, node_runtime, normalize, write

ROOT = HERE.parents[1]
APP = 'bandableweb'
WEB = HERE / 'web'
VERSION = json.loads((ROOT/'package.json').read_bytes())['version']
NAME = f'Bandable-Web-{VERSION}-fnOS'
OUT = ROOT/'dist'/'fnOS-web'/VERSION

def metadata(d, platform, defaults):
    write(d/'manifest',f"""appname={APP}
version={VERSION}
display_name=乐队有谱前端 Bandable Web
desc=独立托管乐队有谱网页。通过 HTTPS 反代接入，浏览器直连已有后端，不读写曲库数据。
platform={platform}
source=thirdparty
maintainer=Bandable
distributor=Bandable
desktop_uidir=ui
desktop_applaunchname={APP}.Application
service_port=18376
checkport=true
ctl_stop=true
disable_authorization_path=false""")
    write(d/'config/privilege',{'defaults':{'run-as':'package'}})
    write(d/'config/resource',{})
    write(d/'app/ui/config',{'.url':{APP+'.Application':dict(title='乐队有谱前端',icon='images/icon_{0}.png',
          type='url',protocol='http',port='18376',url='/lan',allUsers=True)}})
    def field(key,label,default):
        return dict(type='text',field=key,label=label,helpText='留空使用 '+default,
                    rules=[dict(pattern=r'^(https://[a-z0-9.-]+(:[0-9]{1,5})?/?|)$',message='请填写小写 HTTPS 域名及可选端口，不含路径')])
    write(d/'wizard/config',[dict(stepTitle='前端连接设置',items=[
        dict(type='tips',helpText='仅填写浏览器可访问的 API 地址，不加 /api/v1。保存后重启前端。后端允许的网页地址须为实际访问前端的 HTTPS 地址。'),
        field('wizard_web_api','公网 API（首页）',defaults['BACKEND_ORIGIN']),
        field('wizard_web_lan','内网 API（/lan）',defaults['LAN_BACKEND_ORIGIN'])])])
    for cmd in (d/'cmd').iterdir():
        if cmd.is_file():
            write(cmd,(WEB/'main').read_text(encoding='utf8') if cmd.name=='main' else '#!/bin/sh\nexit 0')
    logo(d)

def verify(pkg,arch,public):
    with tarfile.open(pkg) as f:
        data=f.extractfile('app.tgz').read()
        manifest=f.extractfile('manifest').read().decode()
        for key,value in dict(appname=APP,platform=ARCH[arch][0],version=VERSION,service_port='18376',
                              checksum=hashlib.md5(data).hexdigest()).items():
            assert re.search(r'^'+key+r'\s*=\s*'+re.escape(value)+r'\s*$',manifest,re.M),key
        assert f.getmember('cmd/main').mode==0o755
        assert b'18377' not in f.extractfile('cmd/main').read()
        for key in ('wizard/config','config/resource','config/privilege'):
            json.load(f.extractfile(key))
    with tarfile.open(fileobj=io.BytesIO(data)) as inner:
        assert inner.getmember('bin/node').mode==0o755
        elf=inner.extractfile('bin/node').read(20)
        assert elf[:6]==b'\x7fELF\x02\x01' and int.from_bytes(elf[18:20],'little')==ARCH[arch][1]
        assert json.load(inner.extractfile('ui/config'))['.url'][APP+'.Application']['port']=='18376'
        expected={'public/'+p.relative_to(public).as_posix() for p in public.rglob('*') if p.is_file()}
        expected.update(('bin/node','bin/LICENSE','server.mjs','defaults.json','discovery.mjs','probe.cjs',
                         'config/resource','config/privilege','ui/config','ui/images/icon_64.png','ui/images/icon_256.png'))
        actual={m.name for m in inner if m.isfile()}
        assert actual==expected,actual^expected
        assert json.load(inner.extractfile('public/release.json'))==dict(tag='v'+VERSION,target='fnos')
        assert not any(n.endswith(('.db','.gp','.mxl','.sqlite','.riffpack','.env','.pem','.key')) for n in actual)

def build(fnpack,cache):
    OUT.mkdir(parents=True,exist_ok=True)
    defaults={k:v for k,v in json.loads((ROOT/'worker/wrangler.json').read_bytes())['vars'].items()
              if k in ('BACKEND_ORIGIN','LAN_BACKEND_ORIGIN')}
    sums=[]
    with tempfile.TemporaryDirectory(dir=OUT) as builddir:
        work=Path(builddir)
        subprocess.run(['node',ROOT/'tools/build-frontend.mjs','--fnos'],cwd=work,check=True)
        public=work/'public'
        for arch,(platform,_,_) in ARCH.items():
            stage=work/arch
            stage.mkdir()
            subprocess.run([fnpack,'create',APP],cwd=stage,check=True,stdout=subprocess.DEVNULL)
            d=stage/APP
            metadata(d,platform,defaults)
            a=d/'app'
            shutil.copytree(public,a/'public')
            for name in ('server.mjs','probe.cjs'):
                shutil.copyfile(WEB/name,a/name)
            shutil.copyfile(ROOT/'worker/index.mjs',a/'discovery.mjs')
            write(a/'defaults.json',defaults)
            node_runtime(a,arch,cache)
            subprocess.run([fnpack,'build','--nosign'],cwd=d,check=True)
            pkg=OUT/f'{NAME}-{arch}.fpk'
            normalize(d/(APP+'.fpk'),pkg)
            verify(pkg,arch,public)
            sums.append(hashlib.sha256(pkg.read_bytes()).hexdigest()+'  '+pkg.name)
            print('Verified',pkg,pkg.stat().st_size,flush=True)
    write(OUT/'SHA256SUMS.txt','\n'.join(sums))
    shutil.copyfile(WEB/'README.md',OUT/'飞牛前端安装说明.md')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--fnpack',type=Path,required=True)
    parser.add_argument('--cache',type=Path,required=True)
    opt=parser.parse_args()
    build(opt.fnpack.resolve(),opt.cache.resolve())
