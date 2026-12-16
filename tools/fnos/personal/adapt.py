"""Stage the personal UI in a disposable source tree; never edit the Workers build."""
import json
from pathlib import Path
import re
import shutil
import subprocess

PREFIX = '/app/bandablepersonal'

def edit(path, before, after):
    src=path.read_text(encoding='utf8')
    if before not in src:
        raise ValueError(f'Unexpected frontend source {path.name}: {before}')
    path.write_text(src.replace(before,after),encoding='utf8',newline='\n')

def bundle(root, work, version):
    src=work/'src'
    web=src/'web'
    shutil.copytree(root/'web',web)
    for name in ('search-text.mjs','sidecar.mjs','gtp.mjs','midi.mjs','midi-score.mjs','grade.mjs'):
        shutil.copyfile(root/name,src/name)
    (src/'package.json').write_text(json.dumps(dict(type='module',version=version)),encoding='utf8')
    (src/'tools').mkdir()
    for name in ('build-frontend.mjs','release-tag.mjs'):
        shutil.copyfile(root/'tools'/name,src/'tools'/name)
    builder=src/'tools'/'build-frontend.mjs'
    edit(builder,'cpSync(resolve(root,file),target',"""cpSync(resolve(file.startsWith('node_modules/')?"""+json.dumps(root.as_posix())+""":root,file),target""")
    shutil.copyfile(Path(__file__).with_name('api.js'),web/'api.js')
    for name in ('room.js','hub.js'):
        f=web/name
        edit(f,"import {signalAfter} from './network.js';","")
        edit(f,'signal:signalAfter(', 'timeoutMs:(')
    for name in ('app.js','brush.js'):
        edit(web/name,"'/alpha/dist/","globalThis.bandableBase+'/alpha/dist/")
    edit(web/'app.js',"'/key-worker.js'","globalThis.bandableBase+'/key-worker.js'")
    for f in web.glob('*.js'):
        text=f.read_text(encoding='utf8')
        out=re.sub(r'\b((?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)|indexedDB\.open)\(',r'\1(globalThis.bandableScope+',text)
        if out!=text:
            f.write_text(out,encoding='utf8')
    # The symbol font, workers, audio and user data now share one origin with fnOS.
    subprocess.run(['node',builder,'--fnos'],cwd=work,check=True)
    for name in ('index.html','lan.html'):
        p=work/'public'/name
        # No discovery request or synthetic Response is needed for this same-origin client.
        html=p.read_text(encoding='utf8')
        i=html.index('// Start API discovery')
        j=html.index('</script>',i)
        html=html[:i]+"""globalThis.bandableBase='';
      globalThis.bandableProfile='';
      globalThis.bandableScope='';
    """+html[j:]
        p.write_text(html,encoding='utf8',newline='\n')
