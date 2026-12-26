// Prints examples only. No writes, installation, network calls or CLI invocations.
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('./managed-mcp.mjs',import.meta.url)).replaceAll('\\','/');
const node=process.execPath.replaceAll('\\','/');
const name='chrome-live-cdp-manager';
const json={mcpServers:{[name]:{type:'stdio',command:node,args:[script]}}};
const toml=['[mcp_servers.'+name+']','command = '+JSON.stringify(node),
  'args = '+JSON.stringify([script]),'tool_timeout_sec = 75'].join('\n');
if(process.argv[2]==='--json')console.log(JSON.stringify(json,null,2));
else if(process.argv[2]==='--toml')console.log(toml);
else{
  console.log('仅打印配置示例，未安装或修改任何设置。已有同名配置时请另取名称。');
  console.log('\nCodex 配置片段\n\n'+toml);
  console.log('\n使用 mcpServers 的本地客户端可合并以下条目\n\n'+JSON.stringify(json,null,2));
  console.log('\n只把专用入口交给参与协调的客户端。关闭旧直连工具，随后在新会话调用 status。');
}
