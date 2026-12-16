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
from personal.adapt import PREFIX, bundle
from build import ARCH, HERE, logo, node_runtime, normalize, write

ROOT = HERE.parents[1]
APP = 'bandablepersonal'
WEB = HERE / 'personal'
VERSION = json.loads((ROOT/'package.json').read_bytes())['version']
NAME = f'Bandable-Personal-{VERSION}-fnOS'
OUT = ROOT/'dist'/'personal'/VERSION

def metadata(d, platform, defaults):
    write(d/'manifest',f"""appname={APP}
version={VERSION}
display_name=乐队有谱自用版 Bandable Personal
desc=桌面图标通过飞牛统一网关打开，使用同机 18377 后端。保留 18379 内网备用入口。
platform={platform}
source=thirdparty
maintainer=Bandable
distributor=Bandable
desktop_uidir=ui
desktop_applaunchname={APP}.Application
service_port=18379
checkport=true
ctl_stop=true
disable_authorization_path=false""")
    write(d/'config/privilege',{'defaults':{'run-as':'package'}})
    write(d/'config/resource',{})
    write(d/'app/ui/config',{'.url':{APP+'.Application':dict(title='乐队有谱自用版',icon='images/icon_{0}.png',
          type='iframe',protocol='',gatewayPrefix=PREFIX,gatewaySocket='app.sock',url=PREFIX+'/',allUsers=True)}})
    write(d/'wizard/config',[dict(stepTitle='自用版设置',items=[
        dict(type='tips',helpText='桌面入口走飞牛统一网关，请通过 HTTPS 登录飞牛。下方设置仅供原有 Lucky 备用入口使用，可留空或保留原值。18379 仅限内网使用。'),
        dict(type='text',field='wizard_private_site',label='可选 HTTPS 来源',rules=[
            dict(pattern=r'^(https://[a-z0-9.-]+(:[0-9]{1,5})?|)$',message='留空或填写 HTTPS 来源，不含路径')])])])
    for cmd in (d/'cmd').iterdir():
        if cmd.is_file():
            write(cmd,(WEB/'main').read_text(encoding='utf8') if cmd.name=='main' else '#!/bin/sh\nexit 0')
    logo(d)

def verify(pkg,arch,public):
    with tarfile.open(pkg) as f:
        data=f.extractfile('app.tgz').read()
        manifest=f.extractfile('manifest').read().decode()
        for key,value in dict(appname=APP,platform=ARCH[arch][0],version=VERSION,service_port='18379',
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
        entry=json.load(inner.extractfile('ui/config'))['.url'][APP+'.Application']
        assert entry['gatewayPrefix']==PREFIX and entry['gatewaySocket']=='app.sock' and 'port' not in entry
        assert entry['type']=='iframe' and entry['url']==PREFIX+'/'
        expected={'public/'+p.relative_to(public).as_posix() for p in public.rglob('*') if p.is_file()}
        expected.update(('bin/node','bin/LICENSE','server.mjs','defaults.json','proxy.mjs','gateway.mjs','probe.cjs',
                         'config/resource','config/privilege','ui/config','ui/images/icon_64.png','ui/images/icon_256.png'))
        actual={m.name for m in inner if m.isfile()}
        assert actual==expected,actual^expected
        assert json.load(inner.extractfile('public/release.json'))==dict(tag='v'+VERSION,target='personal')
        assert not any(n.endswith(('.db','.gp','.mxl','.sqlite','.riffpack','.env','.pem','.key')) for n in actual)

def prepare(public):
    for name in ('index.html','lan.html'):
        p=public/name
        html=p.read_text(encoding='utf8')
        i=html.index('<aside id="fnos-preview"')
        html=html[:i]+"""<style>.switch-entry,html.guest #account-form{display:none!important}</style>
    <script>
    if(location.protocol==='http:'&&(globalThis.bandableBase||location.hostname!=='127.0.0.1'))document.documentElement.classList.add('guest');
    document.addEventListener('DOMContentLoaded',()=>{
      const guest=document.documentElement.classList.contains('guest');
      document.getElementById('entry-name').textContent=guest?'只读访客':globalThis.bandableBase?'自用版 · 飞牛统一网关':'自用版 · 飞牛内网';
      if(guest){
        const form=document.getElementById('account-form');
        form.inert=true;
        form.insertAdjacentHTML('beforebegin','<p>内网访客可以浏览曲库和练谱。请通过 HTTPS 登录飞牛后重新打开应用，或使用原来的 HTTPS 备用入口。</p>');
      }
    });
    </script>"""+html[html.index('</script>',i)+9:]
        assert 'window.bandableConfig' not in html and 'Response.json(' not in html
        write(p,html)
    write(public/'release.json',dict(tag='v'+VERSION,target='personal'))

def build(fnpack,cache):
    OUT.mkdir(parents=True,exist_ok=True)
    defaults={k:v for k,v in json.loads((ROOT/'worker/wrangler.json').read_bytes())['vars'].items()
              if k in ('FRONTEND_ORIGIN','LAN_BACKEND_ORIGIN')}
    sums=[]
    with tempfile.TemporaryDirectory(dir=OUT) as builddir:
        work=Path(builddir)
        bundle(ROOT,work,VERSION)
        public=work/'public'
        prepare(public)
        for arch,(platform,_,_) in ARCH.items():
            stage=work/arch
            stage.mkdir()
            subprocess.run([fnpack,'create',APP],cwd=stage,check=True,stdout=subprocess.DEVNULL)
            d=stage/APP
            metadata(d,platform,defaults)
            a=d/'app'
            shutil.copytree(public,a/'public')
            for name in ('server.mjs','probe.cjs','gateway.mjs'):
                shutil.copyfile(WEB/name,a/name)
            shutil.copyfile(WEB/'proxy.mjs',a/'proxy.mjs')
            write(a/'defaults.json',defaults)
            node_runtime(a,arch,cache)
            subprocess.run([fnpack,'build','--nosign'],cwd=d,check=True)
            pkg=OUT/f'{NAME}-{arch}.fpk'
            normalize(d/(APP+'.fpk'),pkg)
            verify(pkg,arch,public)
            sums.append(hashlib.sha256(pkg.read_bytes()).hexdigest()+'  '+pkg.name)
            print('Verified',pkg,pkg.stat().st_size,flush=True)
    write(OUT/'SHA256SUMS.txt','\n'.join(sums))
    shutil.copyfile(WEB/'README.md',OUT/'自用版说明.md')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--fnpack',type=Path,required=True)
    parser.add_argument('--cache',type=Path,required=True)
    opt=parser.parse_args()
    build(opt.fnpack.resolve(),opt.cache.resolve())
