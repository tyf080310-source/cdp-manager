"""Build auditable archives without local logs or user configuration."""
from pathlib import Path
from build_manager import SERVER, PORTABLE
import json,zipfile,xml.etree.ElementTree as xml,re,hashlib
base=Path(__file__).resolve().parent
src=base/'plugins/chrome-live-cdp'
manifest=json.loads((src/'plugin.json').read_text('utf8'))
mcp=json.loads((src/'mcp.json').read_text('utf8'))
assert manifest['$schema']=='https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
assert mcp['$schema']=='https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
assert manifest['name']==src.name and re.fullmatch(r'\d+\.\d+\.\d+',manifest['version'])
ui=manifest['extensions']['com.openai']['interface']
assert len(ui['shortDescription'])<=30 and ui['category']=='Developer Tools'
for prop in ['logo','composerIcon']:
    icon=src/ui[prop]
    assert src in icon.resolve().parents and icon.is_file()
    assert int(xml.parse(icon).getroot().attrib['width'])>=48
server=mcp['mcpServers'][src.name]
assert server==dict(type='stdio',command='node',args=['${PLUGIN_ROOT}/server/main.mjs'],cwd='${PLUGIN_ROOT}')
assert (src/'server/main.mjs').is_file()
skill=(src/'skills/chrome-live-cdp/SKILL.md').read_text('utf8')
assert skill.startswith('---\n')
front=skill.split('---\n')[1]
# Parse the two flat YAML fields used here. Reject other structures.
meta={}
for line in front.splitlines():
    key,value=line.split(': ',1)
    assert key in ['name','description'] and key not in meta and re.fullmatch(r'[a-zA-Z][A-Za-z0-9 ,.-]+',value)
    meta[key]=value
assert meta['name']==src.name and meta['description']
registry=json.loads((base/'.agents/plugins/marketplace.json').read_text('utf8'))
assert (base/registry['plugins'][0]['source']['path']).resolve()==src
assert registry['plugins'][0]['name']==src.name
entries=['plugin.json','mcp.json','assets/icon.svg','skills/chrome-live-cdp/SKILL.md']+SERVER
assert "version:'"+manifest['version']+"'" in (src/'server/main.mjs').read_text('utf8')
assert sorted(entries)==sorted(x.relative_to(src).as_posix() for x in src.rglob('*') if x.is_file())
def package(name,root,files):
    dest=base/name
    with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED) as z:
        for item in files:
            path=root/item
            assert root in path.resolve().parents and not path.is_symlink()
            raw=path.read_bytes()
            assert b'AppData\\Local\\Google' not in raw and not re.search(rb'ws://127[.]0[.]0[.]1:[0-9]+/devtools/browser/[A-Fa-f0-9-]{32,}',raw)
            z.writestr(item,raw)
    with zipfile.ZipFile(dest) as z:
        assert not z.testzip() and z.namelist()==files
        for x in files:
            assert z.read(x)==(root/x).read_bytes()
            if x.endswith('.json'):json.loads(z.read(x))
        print(dest.name, len(files), dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest()[:16])
package('chrome-live-cdp.zip',src,entries)
if (base/'README.md').is_file():
    package('Chrome-Live-CDP-Windows.zip',base,['README.md','Install-and-Test.cmd','setup.mjs','test/check.mjs','test/fixture.mjs','test/live.mjs','test/keyboard.test.mjs','test/pointer.test.mjs','test/terminal-canvas.test.mjs','build.py','build_manager.py','.agents/plugins/marketplace.json']+PORTABLE+['plugins/chrome-live-cdp/'+x for x in entries])
