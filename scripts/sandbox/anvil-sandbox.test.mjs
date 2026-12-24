import test from 'node:test';
import assert from 'node:assert/strict';
import fsNative from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runController, validateRequest, anvilBucket, anvilRefreshCommand, hostGit, credentialExpiryMessage, waitBriefly, SANDBOX_SPEC_NOTE } from './anvil-sandbox.mjs';

// snapshotId and ghStsPolicy are optional (anvil#63); their own tests live below this loop.
const keys=['repoUrl','forkSha','specPath','gate','scopes','contracts','model','teamId','projectId','vcpus','timeoutMs','localRepo','dispatchId'];
const OIDC='OIDC_TOKEN_marker';
const GH='GH_STS_TOKEN_marker';
const sha='a'.repeat(40);
const execFileAsync=promisify(execFile);
// anvil starts as: bash -c '<wrapper>' anvil <anvil args...>, detached.
const isAnvil=c=>c[0]==='remote'&&c[1].detached===true&&c[1].cmd==='bash'&&c[1].args[2]==='anvil';
const CONTROLLER=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'anvil-sandbox.mjs');
const SUMMONER=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../.scripts/summon-golem.sh');
async function fixture(options={}) {
  const root=await fsNative.mkdtemp(path.join(os.tmpdir(),'anvil-sandbox-test-'));
  const home=path.join(root,'home'); await fsNative.mkdir(home);
  const repo=path.join(root,'repo'); await fsNative.mkdir(repo);
  const req={repoUrl:'https://github.com/acme/repo.git',forkSha:sha,specPath:'spec.md',gate:['npm test'],scopes:['src/**'],contracts:[],model:'luna',snapshotId:'snapshot-approved',teamId:'team-test',projectId:'project-test',ghStsPolicy:'vieko-constructs-development',vcpus:2,timeoutMs:600000,localRepo:repo,dispatchId:'dispatch-123',summonerAddress:'session-address',...(options.req??{})};
  await fsNative.writeFile(path.join(root,'spec.md'),'spec contents\n');
  const request=path.join(root,'request.json'); await fsNative.writeFile(request,JSON.stringify(req));
  const calls=[]; let runNumber=0; let interruptedNow=false; let polls=0; let nowMs=Date.parse('2026-01-01T00:00:00Z');
  const anvilExit=options.anvilExit??(options.verdict==='red'?1:0);
  const sandbox={name:'sandbox-test'};
  const sdk={
    async create(opts){calls.push(['create',opts]);return sandbox;},
    async runCommand(sb,opts){calls.push(['remote',opts]);runNumber++;
      if(opts.detached && options.interrupted) interruptedNow=true;
      if(opts.detached && options.throwRun) throw (options.throwRun instanceof Error?options.throwRun:new Error('simulated run failure'));
      if(opts.detached) return {cmdId:'cmd-anvil',exitCode:null};
      let stdout='',stderr='',exitCode=0;
      const line=opts.args?.at(-1)||'';
      if(opts.cmd==='git' && opts.args?.includes('--porcelain')) stdout=runNumber>(options.anvilRunNumber??6)?'worktree /vercel/repo\nHEAD aaa\n\nworktree /vercel/repo-anvil/anvil-spec-x\nHEAD bbb\nbranch refs/heads/anvil/spec/x\n':'worktree /vercel/repo\nHEAD aaa\n';
      else if(opts.cmd==='bash' && line.includes('GITHUB_BLOCKED')) stdout='GITHUB_BLOCKED REGISTRY_BLOCKED GATEWAY_OK';
      else if(opts.cmd==='bash' && line.includes('git fetch -q origin')) {stdout=options.refreshOutput??'';if((options.refreshDiffExitCode??1)!==0)calls.push(['refresh-npmci']);exitCode=options.refreshExitCode??0;}
      else if(opts.cmd==='bash' && line.includes('/opt/anvil-snapshot')) stdout=options.lockMismatch?'bad-hash':`${options.remoteLockHash??options.registry?.find(record=>record.snapshotId===options.remoteSnapshotId)?.lockfileHash??sha}\n`;
      else if(opts.cmd==='bash' && (line.includes('pnpm fetch --frozen-lockfile')||line.includes('npm ci --no-audit --no-fund --ignore-scripts'))) {stdout=options.deltaOutput??'';exitCode=options.deltaExitCode??0;}
      else if(opts.cmd==='bash' && line.includes('GATEWAY_OK')) stdout=options.setupContradiction==='github'?'GATEWAY_OK':options.setupContradiction?'':'GATEWAY_OKGITHUB_OK';
      const result={exitCode,output:async stream=>stream==='stdout'?stdout:stream==='stderr'?stderr:`${stdout}${stderr}`};
      return result;
    },
    // pollErrors: rejections first; pollPending: then this many waits that end with anvil still running; then the exit code.
    async waitCommand(sb,command,ms){calls.push(['poll',command.cmdId,ms]);polls++;
      const errors=options.pollErrors??[];
      if(polls<=errors.length)throw errors[polls-1];
      if(polls-errors.length<=(options.pollPending??0)){nowMs+=ms;return null;}
      return {exitCode:anvilExit};
    },
    async setNetworkPolicy(sb,policy){calls.push(['policy',policy]);},
    async writeFiles(sb,files){calls.push(['writeFiles',files]);},
    async readFileToBuffer(sb,{path:remote}){calls.push(['read',remote]);if(options.retrieveFailure&&remote==='/tmp/golem.patch')throw new Error('transfer failed');
      // The shell redirect makes anvil's two files; a start that never happened leaves none.
      if((options.throwRun||options.noAnvilOutput)&&(remote==='/tmp/anvil.log'||remote==='/tmp/anvil-result.json'))return null;
      const result=options.resultText??JSON.stringify({passed:options.verdict==='red'?false:options.verdict==='void'?null:true,attempts:1,branch:'remote-branch'});
      return Buffer.from(remote==='/tmp/golem.patch'?(options.patch??''):remote==='/tmp/anvil-state.tgz'?'fake archive':remote==='/tmp/anvil.log'?(options.anvilLog??'remote log'):remote==='/tmp/anvil-result.json'?result:'{}');},
    async stop(sb){calls.push(['stop']);if(options.stopFailure)throw new Error('stop failed');},
  };
  const fs={...fsNative,exists:async p=>{try{await fsNative.lstat(p);return true}catch{return false}}};
  const git={
    async assertClean(){calls.push(['clean']);}, async refuseCollision(){calls.push(['collision']);}, async worktreeAdd(repo,dir){calls.push(['worktree']);await fsNative.mkdir(dir,{recursive:true});await fsNative.writeFile(path.join(dir,'package.json'),JSON.stringify(options.packageJson??{}));const lockfile=options.lockfile??'pnpm-lock.yaml';await fsNative.writeFile(path.join(dir,lockfile),'lockfile\n');},
    async lockfileHash(){return sha;}, async applyCheck(){calls.push(['apply-check']);if(options.applyCheckFailure)throw new Error('patch rejected');},
    async apply(){calls.push(['apply']);}, async verifyImported(repo,id){calls.push(['verify-imported',id]);if(options.verifyFailure)throw new Error('status missing dispatch');},
  };
  const exec={async run(cmd,args,opts={}){calls.push(['exec',cmd,args]); if(args[0]==='-tzf')return{stdout:options.archivePath??'.anvil/--vercel-repo--/runs/run.json'};if(args[0]==='-tvzf')return{stdout:options.archiveVerbose??''};if(args[0]==='-xzf'){const target=path.join(opts.cwd,'.anvil','--vercel-repo--','runs','run.json');await fsNative.mkdir(path.dirname(target),{recursive:true});await fsNative.writeFile(target,JSON.stringify(options.archiveRecord??{branch:'remote',pid:123}));if(options.sessionDir){const sess=path.join(opts.cwd,'.anvil','--vercel-repo--','sessions','--vercel-repo-anvil-x--');await fsNative.mkdir(sess,{recursive:true});await fsNative.writeFile(path.join(sess,'t.jsonl'),'{}\n');}}return{stdout:''};}};
  const logs=[];
  const credentials={
    async getOidcToken(){calls.push(['oidc']);return OIDC;},
    async fetch(url,requestOptions){
      calls.push(['mint',url,requestOptions]);
      const status=options.stsStatus??(options.denied?403:options.failed?500:200);
      return {ok:status>=200&&status<300,status,text:async()=>options.denied?'POLICY_DENIED: policy does not allow this identity':'upstream failure',json:async()=>({token:GH,expires_at:options.expiresAt??'2026-01-01T00:20:00.000Z'})};
    },
  };
  const clock={homeDir:home,env:{VERCEL_TOKEN:'V_TOKEN_marker',AI_GATEWAY_API_KEY:'AI_KEY_marker',VERCEL_TEAM_ID:'team-test',VERCEL_PROJECT_ID:'project-test',ANVIL_SANDBOX_SNAPSHOT_ID:'snapshot-approved'},now:()=>new Date(nowMs),sleep:async ms=>{calls.push(['sleep',ms]);nowMs+=ms;},isInterrupted:()=>interruptedNow};
  const secrets=['V_TOKEN_marker',OIDC,GH,'AI_KEY_marker'];
  const old=Object.fromEntries(['VERCEL_TOKEN','AI_GATEWAY_API_KEY'].map(k=>[k,process.env[k]]));
  [process.env.VERCEL_TOKEN,process.env.AI_GATEWAY_API_KEY]=[secrets[0],secrets[3]];
  const snapshots=options.registry?{async list(){return options.registry;},async currentAnvilSha(){return options.currentAnvilSha??null;},async build(args){calls.push(['build',args]);return options.built??{snapshotId:'snapshot-rebuilt',lockfileHash:sha};}}:undefined;
  return {root,home,repo,req,request,calls,sdk,fs,git,exec,credentials,logs,clock,secrets,old,async run(){try{return await runController(request,{sdk,fs,git,exec,credentials,clock,snapshots,log:m=>logs.push(m)});}finally{for(const k of ['VERCEL_TOKEN','AI_GATEWAY_API_KEY']){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}},async clean(){await fsNative.rm(root,{recursive:true,force:true});}};
}

for (const missing of keys) test(`request validation missing ${missing} has no create`,async()=>{
  const f=await fixture(); delete f.req[missing]; await fsNative.writeFile(f.request,JSON.stringify(f.req));
  const r=await f.run(); assert.equal(r.exitCode,4); assert.equal(f.calls.some(c=>c[0]==='create'),false); await f.clean();
});

const baseRequest={repoUrl:'https://github.com/acme/repo.git',forkSha:sha,specPath:'spec.md',gate:['npm test'],scopes:['src/**'],contracts:[],model:'luna',snapshotId:'snapshot-approved',teamId:'team-test',projectId:'project-test',ghStsPolicy:'vieko-constructs-development',vcpus:2,timeoutMs:600000,localRepo:'/tmp/repo',dispatchId:'dispatch-123',summonerAddress:'session-address'};
test('validateRequest accepts a request missing snapshotId, ghStsPolicy, or both (anvil#63)',async()=>{
  for(const drop of [['snapshotId'],['ghStsPolicy'],['snapshotId','ghStsPolicy']]){
    const r={...baseRequest};for(const k of drop)delete r[k];
    const validated=validateRequest(r,'/tmp/request.json');
    for(const k of drop)assert.equal(k in validated,false);
  }
});
test('validateRequest rejects empty optional strings rather than treating them as absent',async()=>{
  for(const k of ['snapshotId','ghStsPolicy','summonerAddress'])assert.throws(()=>validateRequest({...baseRequest,[k]:''},'/tmp/request.json'),/non-empty string/);
});
test('exactSnapshot accepts only a boolean request value',()=>{
  assert.equal(validateRequest({...baseRequest,exactSnapshot:true},'/tmp/request.json').exactSnapshot,true);
  assert.equal(validateRequest({...baseRequest,exactSnapshot:false},'/tmp/request.json').exactSnapshot,false);
  assert.throws(()=>validateRequest({...baseRequest,exactSnapshot:'true'},'/tmp/request.json'),/exactSnapshot must be a boolean/);
});
test('maxAttempts accepts only an integer from 1 to 5',()=>{
  assert.equal(validateRequest({...baseRequest,maxAttempts:1},'/tmp/request.json').maxAttempts,1);
  assert.equal('maxAttempts' in validateRequest(baseRequest,'/tmp/request.json'),false);
  for(const bad of [0,6,1.5,'1',true])assert.throws(()=>validateRequest({...baseRequest,maxAttempts:bad},'/tmp/request.json'),/maxAttempts must be an integer from 1 to 5/);
});
test('maxAttempts reaches anvil as --max-attempts, and is absent by default',async()=>{
  const anvilArgs=f=>f.calls.find(isAnvil)[1].args;
  const capped=await fixture({req:{maxAttempts:1}});assert.equal((await capped.run()).exitCode,0);
  const args=anvilArgs(capped);assert.equal(args[args.indexOf('--max-attempts')+1],'1');await capped.clean();
  const plain=await fixture();assert.equal((await plain.run()).exitCode,0);
  assert.equal(anvilArgs(plain).includes('--max-attempts'),false);await plain.clean();
});
test('pinned snapshot errors distinguish an unset controller pin from a different pin',async()=>{
  for(const [envValue,expected] of [[undefined,/not set in the controller's environment/],['different-pin',/differs from ANVIL_SANDBOX_SNAPSHOT_ID different-pin/]]){
    const f=await fixture();
    if(envValue===undefined)delete f.clock.env.ANVIL_SANDBOX_SNAPSHOT_ID;else f.clock.env.ANVIL_SANDBOX_SNAPSHOT_ID=envValue;
    const result=await f.run();
    assert.equal(result.exitCode,4);assert.ok(f.logs.some(line=>expected.test(line)));assert.equal(f.calls.some(call=>call[0]==='create'),false);
    await f.clean();
  }
});
test('request rejects bad SHA, empty gate, --link, traversal, unknown keys before allocation',async()=>{
  for(const mutate of [r=>r.forkSha='bad',r=>r.gate=[],r=>r.gate=['anvil run --link'],r=>r.specPath='../outside',r=>r.extra=true]){
    const f=await fixture();mutate(f.req);await fsNative.writeFile(f.request,JSON.stringify(f.req));const out=await f.run();assert.equal(out.exitCode,4);assert.equal(f.calls.some(c=>c[0]==='create'),false);await f.clean();
  }
});
test('symlinked request inputs are rejected before sandbox creation',async()=>{const f=await fixture();await fsNative.unlink(path.join(f.root,'spec.md'));await fsNative.symlink(path.join(f.root,'outside.md'),path.join(f.root,'spec.md'));await fsNative.writeFile(path.join(f.root,'outside.md'),'spec');const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(c=>c[0]==='create'),false);await f.clean();});
test('policies have fetch-only GitHub matchers, gateway-only agent policy, no wildcard',async()=>{
  const f=await fixture();const r=await f.run();if(r.exitCode!==0)console.error(f.logs,f.calls);assert.equal(r.exitCode,0);const create=f.calls.find(c=>c[0]==='create')[1];const p=create.networkPolicy;
  const mintCalls=f.calls.filter(c=>c[0]==='mint');assert.equal(mintCalls.length,1);assert.equal(f.calls.some(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('pnpm fetch --frozen-lockfile')),false);assert.equal(r.snapshotMatch,'exact');assert.equal(JSON.parse(await fsNative.readFile(path.join(r.artifactDir,'manifest.json'),'utf8')).snapshotMatch,'exact');assert.equal(JSON.parse(await fsNative.readFile(path.join(r.artifactDir,'handoff-result.json'),'utf8')).snapshotMatch,'exact');assert.equal(f.calls.filter(c=>c[0]==='oidc').length,1);assert.equal(mintCalls[0][1],'https://gh-sts.vercel-infra.com/token');assert.equal(mintCalls[0][2].method,'POST');assert.equal(mintCalls[0][2].headers.Authorization,`Bearer ${OIDC}`);assert.deepEqual(JSON.parse(mintCalls[0][2].body),{owner:'acme',repo:'repo',permissions:{contents:'read'},policy:f.req.ghStsPolicy});
  const ghHeaders=p.allow['github.com'].map(rule=>rule.transform[0].headers.Authorization);const ghBasic=`Basic ${Buffer.from(`x-access-token:${GH}`).toString('base64')}`;assert.deepEqual(ghHeaders,[ghBasic,ghBasic]);const createJson=JSON.stringify(create);assert.equal(createJson.split(ghBasic).length-1,2);assert.equal(createJson.includes(GH),false);assert.equal(JSON.stringify(f.calls.filter(c=>c[0]!=='create')).includes(GH),false);assert.equal(JSON.stringify(f.calls.filter(c=>c[0]!=='create')).includes(Buffer.from(GH).toString('base64')),false);
  assert.deepEqual(Object.keys(p.allow).sort(),['ai-gateway.vercel.sh','github.com']);assert.deepEqual(f.calls.find(c=>c[0]==='create')[1].source,{type:'snapshot',snapshotId:'snapshot-approved'});assert.equal(p.allow['github.com'].length,2);assert.equal(p.allow['*'],undefined);
  assert.deepEqual(Object.keys(f.calls.find(c=>c[0]==='policy')[1].allow),['ai-gateway.vercel.sh']);
  assert.deepEqual(p.allow['github.com'][0].match.path,{exact:'/acme/repo.git/info/refs'});assert.deepEqual(p.allow['github.com'][0].match.method,['GET']);assert.deepEqual(p.allow['github.com'][1].match.method,['POST']);
  const order=f.calls.map(c=>c[0]);assert.ok(order.indexOf('read')<order.indexOf('stop'));const command=f.calls.find(isAnvil)[1].args.slice(3);assert.equal(command[0],'run');assert.ok(command.includes('--from'));assert.ok(command.includes(sha));assert.ok(command.includes('--gate-timeout'));assert.ok(command.includes('600s'));assert.ok(command.includes('--verify'));await f.clean();
});
test('gh-sts policy denial exits 4 once before any sandbox call and logs the policy',async()=>{const f=await fixture({denied:true});const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.filter(c=>c[0]==='mint').length,1);assert.equal(f.calls.some(c=>c[0]==='create'||c[0]==='remote'),false);assert.ok(f.logs.some(line=>line.includes(f.req.ghStsPolicy)&&line.includes('403')&&line.includes('POLICY_DENIED')));await f.clean();});
test('gh-sts server error exits 4 without retry or sandbox creation',async()=>{const f=await fixture({failed:true});const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.filter(c=>c[0]==='mint').length,1);assert.equal(f.calls.some(c=>c[0]==='create'),false);await f.clean();});
test('gh-sts token below the 10-minute setup budget is refused',async()=>{const f=await fixture({expiresAt:'2026-01-01T00:09:59.999Z'});const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.filter(c=>c[0]==='mint').length,1);assert.equal(f.calls.some(c=>c[0]==='create'),false);await f.clean();});
test('no ghStsPolicy: public repo dispatches with no gh-sts request and a plain github.com allow',async()=>{
 const f=await fixture();delete f.req.ghStsPolicy;await fsNative.writeFile(f.request,JSON.stringify(f.req));const r=await f.run();if(r.exitCode!==0)console.error(f.logs,f.calls);assert.equal(r.exitCode,0);
 assert.equal(f.calls.some(c=>c[0]==='mint'),false);
 const create=f.calls.find(c=>c[0]==='create')[1];const p=create.networkPolicy;
 assert.deepEqual(p.allow['github.com'],[]);
 assert.deepEqual(p.allow['ai-gateway.vercel.sh'][0].transform[0].headers,{Authorization:`Bearer AI_KEY_marker`});
 await f.clean();
});
test('no ghStsPolicy: an anonymously unreachable repo names the credential gap (anvil#63)',async()=>{
 const f=await fixture({setupContradiction:'github'});delete f.req.ghStsPolicy;await fsNative.writeFile(f.request,JSON.stringify(f.req));const r=await f.run();assert.equal(r.exitCode,4);
 assert.ok(f.logs.some(l=>l.includes('not reachable anonymously')&&l.includes('vercel/*')&&l.includes('anvil#63')));
 await f.clean();
});
test('policy contradiction aborts before anvil, still collects and stops',async()=>{const f=await fixture({setupContradiction:true});const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(isAnvil),false);assert.ok(f.calls.some(c=>c[0]==='read'));assert.equal(f.calls.at(-1)[0],'stop');await f.clean();});
test('OIDC and minted secrets never enter remote env/args, written files, logs, or manifest',async()=>{
 const f=await fixture();const result=await f.run();const ghBasic=Buffer.from(`x-access-token:${GH}`).toString('base64');const basic=`Basic ${ghBasic}`;const sensitive=[...f.secrets,...f.secrets.map(s=>Buffer.from(s).toString('base64')),ghBasic,basic];const serialized=JSON.stringify(f.calls.filter(c=>['remote','writeFiles'].includes(c[0])));for(const s of sensitive)assert.equal(serialized.includes(s),false);for(const line of f.logs)for(const s of sensitive)assert.equal(line.includes(s),false);const manifest=await fsNative.readFile(path.join(result.artifactDir,'manifest.json'),'utf8');for(const s of sensitive)assert.equal(manifest.includes(s),false);const files=await fsNative.readdir(result.artifactDir);for(const name of files){const file=path.join(result.artifactDir,name);if((await fsNative.lstat(file)).isFile()){const text=await fsNative.readFile(file);for(const s of sensitive)assert.equal(text.includes(s),false);}}await f.clean();
});
for(const [name,opts,code] of [['green',{},0],['red',{verdict:'red'},1],['void',{verdict:'void'},2],['thrown run',{throwRun:true},2],['SIGTERM',{interrupted:true},2]]) test(`collection precedes stop for ${name}`,async()=>{
 const f=await fixture(opts);const r=await f.run();assert.equal(r.exitCode,code);assert.ok(f.calls.some(c=>c[0]==='read'));assert.ok(f.calls.findIndex(c=>c[0]==='read')<f.calls.findIndex(c=>c[0]==='stop'));await f.clean();
});
// dotfiles#73: anvil runs detached and is polled; no HTTP call lasts for the whole run.
const handoffOf=async r=>JSON.parse(await fsNative.readFile(path.join(r.artifactDir,'handoff-result.json'),'utf8'));
const fetchFailed=()=>Object.assign(new TypeError('fetch failed'),{cause:Object.assign(new Error('Headers Timeout Error'),{code:'UND_ERR_HEADERS_TIMEOUT'})});
test('the handoff passes on how strong the gate was, and not the sandbox commit',async()=>{
 const gate={commands:['npm test'],source:'explicit',timeoutMs:120000};
 const f=await fixture({resultText:JSON.stringify({passed:true,attempts:1,branch:'remote-branch',baseline:'green',contract:false,scope:true,gate,commit:'c'.repeat(40)})});
 const h=await handoffOf(await f.run());
 assert.equal(h.baseline,'green');assert.equal(h.contract,false);assert.equal(h.scope,true);assert.deepEqual(h.gate,gate);
 // The work comes back as a patch, so the commit anvil made in the sandbox does not exist locally.
 assert.equal('commit' in h,false);
 // A result from an anvil that reports none of these stays unknown, not false.
 const old=await handoffOf(await (await fixture()).run());
 assert.equal(old.baseline,null);assert.equal(old.contract,null);assert.equal(old.scope,null);assert.equal(old.gate,null);
});
test('anvil starts detached with the run budget as timeoutMs and its output redirected to files',async()=>{
 const f=await fixture();const r=await f.run();assert.equal(r.exitCode,0);
 const start=f.calls.find(isAnvil)[1];
 assert.equal(start.detached,true);assert.equal(start.args[0],'-c');assert.match(start.args[1],/^exec anvil "\$@" > \/tmp\/anvil-result\.json 2> \/tmp\/anvil\.log$/);
 assert.equal(start.timeoutMs,600000-5*60_000);assert.equal('timeout' in start,false);
 assert.equal(f.calls.filter(c=>c[0]==='remote'&&c[1].detached).length,1);
 assert.deepEqual(f.calls.filter(c=>c[0]==='poll').map(c=>c[1]),['cmd-anvil']);
 // The controller no longer writes anvil's output into the sandbox: the shell did.
 assert.equal(f.calls.some(c=>c[0]==='writeFiles'&&c[1].some(file=>file.path==='/tmp/anvil.log'||file.path==='/tmp/anvil-result.json')),false);
 const handoff=await handoffOf(r);assert.equal(handoff.verdict,'green');assert.equal(handoff.voidReason,null);assert.equal(handoff.anvilRunning,false);assert.equal(handoff.anvilExitCode,0);
 await f.clean();
});
test('a quiet run is polled with 20-second waits until anvil exits',async()=>{
 const f=await fixture({pollPending:9});const r=await f.run();assert.equal(r.exitCode,0);
 assert.deepEqual(f.calls.filter(c=>c[0]==='poll').map(c=>c[2]),Array(10).fill(20_000));
 assert.equal(f.calls.some(c=>c[0]==='sleep'),false);
 assert.ok(f.logs.some(l=>/^phase anvil 180000ms/.test(l)));
 assert.ok(f.calls.findIndex(c=>c[0]==='apply')>0);assert.equal(r.importStatus,'complete');
 await f.clean();
});
test('a rejected poll is logged with its cause code and elapsed time, then retried',async()=>{
 const f=await fixture({pollPending:1,pollErrors:[fetchFailed(),fetchFailed()]});const r=await f.run();
 assert.equal(r.exitCode,0);assert.equal(r.verdict,'green');assert.equal(r.importStatus,'complete');
 const failures=f.logs.filter(l=>l.startsWith('anvil poll failed'));
 assert.equal(failures.length,2);assert.match(failures[0],/\(1 in a row, t\+0s\): fetch failed \(UND_ERR_HEADERS_TIMEOUT\); retrying/);assert.match(failures[1],/\(2 in a row, t\+20s\)/);
 assert.equal(f.logs.some(l=>l.startsWith('run error')),false);
 await f.clean();
});
test('a rejected start is void with the real error, and the missing anvil output does not fail retrieval',async()=>{
 const f=await fixture({throwRun:fetchFailed(),patch:'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-a\n+b\n'});const r=await f.run();
 assert.equal(r.exitCode,2);assert.equal(r.verdict,'void');
 assert.ok(f.logs.some(l=>/^run error: fetch failed \(UND_ERR_HEADERS_TIMEOUT\) after 0s$/.test(l)),f.logs.join('\n'));
 assert.equal(r.retrievalStatus,'complete');assert.equal(r.importStatus,'complete');
 assert.ok(f.calls.some(c=>c[0]==='apply'));assert.ok(f.calls.some(c=>c[0]==='verify-imported'));
 assert.ok(f.calls.findIndex(c=>c[0]==='apply')<f.calls.findIndex(c=>c[0]==='stop'));
 for(const name of ['anvil.log','anvil-result.json'])assert.equal(await fsNative.readFile(path.join(r.artifactDir,name),'utf8'),'');
 const handoff=await handoffOf(r);
 assert.equal(handoff.passed,null);assert.equal(handoff.verdict,'void');assert.equal(handoff.voidReason,'run error: fetch failed (UND_ERR_HEADERS_TIMEOUT) after 0s');assert.equal(handoff.anvilRunning,null);
 await f.clean();
});
test('a run budget that ends with anvil still running is void, records that, and keeps the patch',async()=>{
 const f=await fixture({pollPending:Infinity,patch:'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-a\n+b\n'});const r=await f.run();
 assert.equal(r.exitCode,2);assert.equal(r.verdict,'void');assert.equal(r.anvilRunning,true);
 // 300 s budget plus one interval, at 20 s a poll; then the 5 s check before collection.
 assert.deepEqual(f.calls.filter(c=>c[0]==='poll').map(c=>c[2]),[...Array(16).fill(20_000),5_000]);
 assert.ok(f.logs.some(l=>l==='anvil running (t+300s)'));
 assert.ok(f.logs.some(l=>l==='anvil was still running when the controller gave up'));
 assert.equal(r.retrievalStatus,'complete');assert.equal(r.importStatus,'complete');assert.ok(f.calls.some(c=>c[0]==='apply'));
 assert.equal(await fsNative.readFile(path.join(r.artifactDir,'anvil.log'),'utf8'),'remote log');
 const handoff=await handoffOf(r);assert.equal(handoff.verdict,'void');assert.equal(handoff.anvilRunning,true);
 assert.match(handoff.voidReason,/^run error: run budget of 300s ended with no exit code from anvil after 320s$/);
 await f.clean();
});
test('polls that fail until the budget ends are void, and the state of anvil is unknown',async()=>{
 const f=await fixture({pollErrors:Array.from({length:40},fetchFailed)});const r=await f.run();
 assert.equal(r.exitCode,2);assert.equal(r.verdict,'void');assert.equal(r.anvilRunning,null);
 assert.match((await handoffOf(r)).voidReason,/run budget of 300s ended with no exit code from anvil \(the last 16 polls failed\) after 320s/);
 assert.ok(f.logs.some(l=>l==='no answer on whether anvil was still running'));
 assert.equal(r.importStatus,'complete');
 await f.clean();
});
test('waitBriefly gives the exit code, null for a command that is still running, and rejects other failures',async()=>{
 const hanging={wait:({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))};
 assert.deepEqual(await waitBriefly({wait:async()=>({exitCode:3})},1000),{exitCode:3});
 assert.equal(await waitBriefly(hanging,20),null);
 await assert.rejects(waitBriefly({wait:async()=>{throw fetchFailed();}},1000),/fetch failed/);
 // The controller's own interrupt is not "still running".
 const interrupt=new AbortController();setTimeout(()=>interrupt.abort(new Error('interrupted')),10);
 await assert.rejects(waitBriefly(hanging,1000,interrupt.signal),/interrupted/);
});
test('anvil killed at the run budget is void with the budget as the reason',async()=>{
 const f=await fixture({pollPending:15,anvilExit:137,resultText:''});const r=await f.run();
 assert.equal(r.exitCode,2);assert.equal(r.verdict,'void');assert.equal(r.anvilRunning,false);
 assert.equal((await handoffOf(r)).voidReason,'run budget of 300s ended and the sandbox killed anvil (exit 137)');
 await f.clean();
});
test('an early exit with no result names the exit code; anvil\'s own void reason wins when it gave one',async()=>{
 const crashed=await fixture({anvilExit:127,resultText:''});const r=await crashed.run();
 assert.equal(r.exitCode,2);assert.equal((await handoffOf(r)).voidReason,'anvil exited 127 without a passed or failed result');await crashed.clean();
 const own=await fixture({anvilExit:2,resultText:JSON.stringify({passed:null,voidReason:'scope breach',attempts:2})});const o=await own.run();
 assert.equal(o.exitCode,2);const handoff=await handoffOf(o);assert.equal(handoff.voidReason,'scope breach');assert.equal(handoff.attempts,2);await own.clean();
});
test('an interrupt during the run is void, names the interrupt, and still imports',async()=>{
 const f=await fixture({interrupted:true});const r=await f.run();
 assert.equal(r.exitCode,2);assert.equal(f.calls.some(c=>c[0]==='sleep'),false);
 assert.equal((await handoffOf(r)).voidReason,'controller interrupted after 0s');assert.equal(r.importStatus,'complete');
 await f.clean();
});
test('anvil output is sanitized on the way from the sandbox to the artifact directory',async()=>{
 const f=await fixture({anvilLog:'key V_TOKEN_marker and AI_KEY_marker in the log'});const r=await f.run();assert.equal(r.exitCode,0);
 assert.equal(await fsNative.readFile(path.join(r.artifactDir,'anvil.log'),'utf8'),'key [REDACTED] and [REDACTED] in the log');
 await f.clean();
});
test('after a completed run a missing anvil result still fails retrieval',async()=>{
 const f=await fixture({noAnvilOutput:true});const r=await f.run();
 assert.equal(r.exitCode,2);assert.match(r.retrievalStatus,/^failed: anvil\.log: empty transfer; anvil-result\.json: empty transfer$/);assert.equal(r.importStatus,'not-started');
 await f.clean();
});
test('retrieval failure after green is exit 3 and stops',async()=>{const f=await fixture({retrieveFailure:true});const r=await f.run();assert.equal(r.exitCode,3);assert.equal(f.calls.at(-1)[0],'stop');assert.equal(r.retrievalStatus.startsWith('failed'),true);assert.equal(await fsNative.readFile(path.join(r.artifactDir,'anvil.log'),'utf8'),'remote log');await f.clean();});
test('lockfile mismatch aborts before policy switch',async()=>{const f=await fixture({lockMismatch:true});const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(c=>c[0]==='policy'),false);assert.equal(f.calls.at(-1)[0],'stop');await f.clean();});
test('unsafe patch and apply-check failure are refused',async()=>{
 for(const opts of [{patch:'diff --git a/../escape b/../escape\n--- a/../escape\n+++ b/../escape\n'},{patch:'diff --git a/link b/link\nnew file mode 120000\n--- /dev/null\n+++ b/link\n+target\n'},{applyCheckFailure:true}]){const f=await fixture(opts);const r=await f.run();assert.equal(r.exitCode,3);assert.equal(f.calls.some(c=>c[0]==='apply'),false);await f.clean();}
});
test('record import rewrites branch, removes pid, and annotates sandbox',async()=>{
 const f=await fixture({archivePath:'.anvil/--vercel-repo--/runs/run.json',archiveRecord:{branch:'remote',pid:123,note:'original'}});const r=await f.run();assert.equal(r.exitCode,0);const imported=JSON.parse(await fsNative.readFile(path.join(f.home,'.anvil',anvilBucket(f.repo),'runs','run.json'),'utf8'));assert.equal(imported.branch,'golem/dispatch-123');assert.equal('pid' in imported,false);assert.match(imported.note,/sandbox-test/);assert.equal(r.importStatus,'complete');await f.clean();
});
test('unsafe archive paths and archive symlinks are refused',async()=>{
 for(const opts of [{archivePath:'.anvil/--vercel-repo--/runs/../escape.json'},{archiveVerbose:'lrwxrwxrwx user/group 0 link -> /tmp/out'}]){const f=await fixture(opts);const r=await f.run();assert.equal(r.exitCode,3);assert.equal(f.calls.some(c=>c[0]==='exec'&&c[2][0]==='-xzf'),false);await f.clean();}
});
test('local status verification failure blocks green handoff',async()=>{const f=await fixture({verifyFailure:true});const r=await f.run();assert.equal(r.exitCode,3);assert.match(r.importStatus,/status missing dispatch/);await f.clean();});
test('record collision refuses import without overwriting local record',async()=>{
 const f=await fixture({archivePath:'.anvil/--vercel-repo--/runs/run.json',archiveRecord:{branch:'remote',pid:123}});const target=path.join(f.home,'.anvil',anvilBucket(f.repo),'runs','run.json');await fsNative.mkdir(path.dirname(target),{recursive:true});await fsNative.writeFile(target,'local');const r=await f.run();assert.equal(r.exitCode,3);assert.equal(await fsNative.readFile(target,'utf8'),'local');await f.clean();
});

test('collection runs in the worktree anvil created under the sandbox home, excluding the contract seed',async()=>{
 const f=await fixture();const r=await f.run();assert.equal(r.exitCode,0);
 const collect=f.calls.find(c=>c[0]==='remote'&&c[1].cmd==='bash'&&String(c[1].args.at(-1)).includes('/tmp/golem.patch'));
 assert.ok(collect,'collection command present');const line=collect[1].args.at(-1);
 assert.ok(line.includes("cd '/vercel/repo-anvil/anvil-spec-x'"),line.slice(0,200));assert.ok(line.includes(":!.anvil-input"));
 await f.clean();});

test('session transcripts import as a directory per session under the local bucket',async()=>{
 const f=await fixture({archivePath:'.anvil/--vercel-repo--/runs/run.json',sessionDir:true});const r=await f.run();assert.equal(r.exitCode,0);
 const copied=await fsNative.readFile(path.join(f.home,'.anvil',anvilBucket(f.repo),'sessions','--vercel-repo-anvil-x--','t.jsonl'),'utf8');assert.equal(copied,'{}\n');
 await f.clean();});

test('registry: an approved snapshot with a stale lockfile gives way to a registered match',async()=>{
 const f=await fixture({registry:[{snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01'},{snapshotId:'snapshot-fresh',repo:'acme/repo',lockfileHash:sha,builtAt:'2026-01-02'},{snapshotId:'snapshot-other-repo',repo:'acme/other',lockfileHash:sha,builtAt:'2026-01-03'}]});
 const r=await f.run();assert.equal(r.exitCode,0);assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,'snapshot-fresh');
 const handoff=JSON.parse(await fsNative.readFile(path.join(f.home,'scratch','logs','golem-repo-dispatch-123','handoff-result.json'),'utf8'));assert.equal(handoff.provenance.snapshotId,'snapshot-fresh');
 await f.clean();});
test('registry near match fetches pnpm delta before gateway-only policy and records near provenance',async()=>{
 const record={snapshotId:'snapshot-near',repo:'acme/repo',lockfileHash:'previous-lock-hash',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',builtAt:'2026-01-02'};
 const f=await fixture({req:{snapshotId:undefined},registry:[record],remoteLockHash:record.lockfileHash});
 const r=await f.run();assert.equal(r.exitCode,0);assert.equal(r.snapshotMatch,'near');
 const create=f.calls.find(c=>c[0]==='create')[1];assert.deepEqual(create.networkPolicy.allow['registry.npmjs.org'],[]);
 const deltaIndex=f.calls.findIndex(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('pnpm fetch --frozen-lockfile'));
 const policyIndex=f.calls.findIndex(c=>c[0]==='policy');assert.ok(deltaIndex>=0&&deltaIndex<policyIndex);
 assert.deepEqual(f.calls.find(c=>c[0]==='policy')[1].allow,Object.fromEntries([['ai-gateway.vercel.sh',create.networkPolicy.allow['ai-gateway.vercel.sh']]]));
 for(const file of ['manifest.json','handoff-result.json'])assert.equal(JSON.parse(await fsNative.readFile(path.join(r.artifactDir,file),'utf8')).snapshotMatch,'near');
 assert.ok(f.logs.some(line=>line.includes('near snapshot snapshot-near')&&line.includes('previous-lo')&&line.includes(sha.slice(0,12))));await f.clean();
});

test('registry near match uses the pinned qualifying snapshot ahead of a newer candidate',async()=>{
 const pinned={snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'pinned-lock',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',builtAt:'2026-01-01'};
 const newer={...pinned,snapshotId:'snapshot-newer',lockfileHash:'new-lock',builtAt:'2026-02-01'};
 const f=await fixture({registry:[pinned,newer],remoteLockHash:pinned.lockfileHash});
 const r=await f.run();assert.equal(r.exitCode,0);assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,pinned.snapshotId);assert.equal(r.snapshotMatch,'near');await f.clean();
});

test('registry near candidate rejects a different pinned manager version or lockfile name',async()=>{
 for(const record of [
  {lockfile:'pnpm-lock.yaml',packageManager:'pnpm@9.9.9'},
  {lockfile:'package-lock.json',packageManager:'pnpm@10.33.0'},
 ]){
  const f=await fixture({req:{snapshotId:undefined},packageJson:{packageManager:'pnpm@10.33.0'},registry:[{snapshotId:'not-compatible',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01',...record}]});
  const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(c=>c[0]==='create'),false);assert.equal(f.calls.some(c=>c[0]==='build'),false);await f.clean();
 }
});

test('registry exactSnapshot skips a near candidate and obeys rebuild approval',async()=>{
 const near={snapshotId:'snapshot-near',repo:'acme/repo',lockfileHash:'old',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',builtAt:'2026-01-01'};
 const f=await fixture({req:{snapshotId:undefined,exactSnapshot:true},registry:[near]});
 const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(c=>c[0]==='create'),false);assert.equal(f.calls.some(c=>c[0]==='build'),false);assert.ok(f.logs.some(line=>line.includes('exactSnapshot requested')&&line.includes('rebuildSnapshot: true')));await f.clean();
 const rebuild=await fixture({req:{snapshotId:undefined,exactSnapshot:true,rebuildSnapshot:true},registry:[near]});
 const rebuilt=await rebuild.run();assert.equal(rebuilt.exitCode,0);assert.equal(rebuild.calls.some(c=>c[0]==='build'),true);assert.equal(rebuilt.snapshotMatch,'exact');await rebuild.clean();
});

test('registry near match for npm runs ci and removes the clone node_modules',async()=>{
 const record={snapshotId:'npm-near',repo:'acme/repo',lockfileHash:'npm-old',lockfile:'package-lock.json',packageManager:'npm@10.2.0',builtAt:'2026-01-01'};
 const f=await fixture({req:{snapshotId:undefined},packageJson:{packageManager:'npm@10.2.0'},lockfile:'package-lock.json',registry:[record],remoteLockHash:record.lockfileHash});
 const r=await f.run();assert.equal(r.exitCode,0);const call=f.calls.find(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('npm ci --no-audit'));
 assert.ok(call);assert.ok(call[1].args.at(-1).includes('--ignore-scripts --offline=false --prefer-offline && rm -rf node_modules'));assert.equal(r.snapshotMatch,'near');await f.clean();
});

test('near snapshot refreshes anvil before gateway-only policy and records both shas',async()=>{
 const current='b'.repeat(40), record={snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'near-stale-hash',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',anvilSha:sha,builtAt:'2026-01-01'};
 const f=await fixture({registry:[record],currentAnvilSha:current,remoteLockHash:record.lockfileHash});
 const r=await f.run();assert.equal(r.exitCode,0);assert.equal(r.snapshotMatch,'near');assert.equal(f.calls.some(call=>call[0]==='build'),false);
 const create=f.calls.find(c=>c[0]==='create')[1];assert.deepEqual(create.networkPolicy.allow['registry.npmjs.org'],[]);
 const refreshIndex=f.calls.findIndex(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('git fetch -q origin'));
 const lockIndex=f.calls.findIndex(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('/opt/anvil-snapshot'));
 const deltaIndex=f.calls.findIndex(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('pnpm fetch --frozen-lockfile'));
 const policyIndex=f.calls.findIndex(c=>c[0]==='policy');assert.ok(lockIndex>=0&&lockIndex<refreshIndex&&refreshIndex<deltaIndex&&deltaIndex<policyIndex);
 assert.ok(f.logs.some(line=>line===`anvil refresh ${sha.slice(0,9)}..${current.slice(0,9)}`));assert.ok(f.logs.some(line=>line.includes('phase anvil-refresh')));
 for(const file of ['manifest.json','handoff-result.json'])assert.deepEqual(JSON.parse(await fsNative.readFile(path.join(r.artifactDir,file),'utf8')).anvilRefresh,{from:sha,to:current});
 await f.clean();
});

test('near delta fetch failure sanitizes secrets in its bounded output',async()=>{
 const record={snapshotId:'snapshot-near',repo:'acme/repo',lockfileHash:'record-lock-hash',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',builtAt:'2026-01-01'};
 const f=await fixture({req:{snapshotId:undefined},registry:[record],remoteLockHash:record.lockfileHash,deltaExitCode:23,deltaOutput:`${'x'.repeat(700)}V_TOKEN_marker${'y'.repeat(1000)}`});
 const r=await f.run();assert.equal(r.exitCode,4);const line=f.logs.find(message=>message.includes('delta fetch command failed (23)'));
 assert.ok(line?.includes('[REDACTED]'));assert.equal(line.includes('V_TOKEN_marker'),false);assert.ok(line.includes('exactSnapshot: true, rebuildSnapshot: true'));await f.clean();
});

test('near snapshot lock check uses the registered hash and failed delta fetch stops before dispatch',async()=>{
 const record={snapshotId:'snapshot-near',repo:'acme/repo',lockfileHash:'record-lock-hash',lockfile:'pnpm-lock.yaml',packageManager:'pnpm@10.33.0',builtAt:'2026-01-01'};
 const mismatch=await fixture({req:{snapshotId:undefined},registry:[record],remoteLockHash:sha});
 const rejected=await mismatch.run();assert.equal(rejected.exitCode,4);assert.equal(mismatch.calls.some(c=>c[0]==='policy'),false);assert.equal(mismatch.calls.at(-1)[0],'stop');await mismatch.clean();
 const f=await fixture({req:{snapshotId:undefined},registry:[record],remoteLockHash:record.lockfileHash,deltaExitCode:17,deltaOutput:'x'.repeat(2000)});
 const r=await f.run();assert.equal(r.exitCode,4);assert.equal(f.calls.some(isAnvil),false);assert.equal(f.calls.at(-1)[0],'stop');const failureLog=f.logs.find(line=>line.includes('delta fetch command failed (17)'));assert.ok(failureLog?.includes('exactSnapshot: true, rebuildSnapshot: true'));assert.ok(failureLog.includes('x'.repeat(1500)));assert.ok(f.logs.some(line=>line.includes('phase delta-install')));await f.clean();
});

test('registry: a stale snapshot with no match and no rebuild approval stops before any sandbox is created',async()=>{
 const f=await fixture({registry:[{snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01'}]});
 const r=await f.run();assert.equal(r.exitCode,4);assert.ok(!f.calls.some(c=>c[0]==='create'));assert.ok(!f.calls.some(c=>c[0]==='build'));assert.ok(f.logs.some(l=>l.includes('rebuildSnapshot: true')));
 await f.clean();});
test('registry: rebuildSnapshot builds at the fork sha and dispatches on the new snapshot',async()=>{
 const f=await fixture({registry:[{snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01'}],req:{rebuildSnapshot:true}});
 const r=await f.run();assert.equal(r.exitCode,0);assert.deepEqual(f.calls.find(c=>c[0]==='build')[1],{repo:f.repo,ref:sha});assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,'snapshot-rebuilt');
 await f.clean();});
test('registry: a rebuild that does not match the fork lockfile is refused',async()=>{
 const f=await fixture({registry:[{snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01'}],req:{rebuildSnapshot:true},built:{snapshotId:'snapshot-wrong',lockfileHash:'other'}});
 const r=await f.run();assert.equal(r.exitCode,4);assert.ok(!f.calls.some(c=>c[0]==='create'));
 await f.clean();});
test('registry: an unknown approved snapshot keeps the in-sandbox hash check as the only guard',async()=>{
 const f=await fixture({registry:[{snapshotId:'something-else',repo:'acme/repo',lockfileHash:'old',builtAt:'2026-01-01'}]});
 const r=await f.run();assert.equal(r.exitCode,0);assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,'snapshot-approved');
 await f.clean();});

test('registry: no snapshotId in the request selects the registered match for the repo and lockfile',async()=>{
 const f=await fixture({req:{snapshotId:undefined},registry:[{snapshotId:'snapshot-other-repo',repo:'acme/other',lockfileHash:sha,builtAt:'2026-01-01'},{snapshotId:'snapshot-match',repo:'acme/repo',lockfileHash:sha,builtAt:'2026-01-02'}]});
 const r=await f.run();if(r.exitCode!==0)console.error(f.logs,f.calls);assert.equal(r.exitCode,0);assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,'snapshot-match');
 await f.clean();});
test('registry: no snapshotId and no match with rebuildSnapshot builds at the fork sha',async()=>{
 const f=await fixture({req:{snapshotId:undefined,rebuildSnapshot:true},registry:[{snapshotId:'snapshot-other-repo',repo:'acme/other',lockfileHash:sha,builtAt:'2026-01-01'}]});
 const r=await f.run();assert.equal(r.exitCode,0);assert.deepEqual(f.calls.find(c=>c[0]==='build')[1],{repo:f.repo,ref:sha});assert.equal(f.calls.find(c=>c[0]==='create')[1].source.snapshotId,'snapshot-rebuilt');
 await f.clean();});
test('registry: no snapshotId, no match, no rebuild stops before any sandbox is created',async()=>{
 const f=await fixture({req:{snapshotId:undefined},registry:[{snapshotId:'snapshot-other-repo',repo:'acme/other',lockfileHash:sha,builtAt:'2026-01-01'}]});
 const r=await f.run();assert.equal(r.exitCode,4);assert.ok(!f.calls.some(c=>c[0]==='create'));assert.ok(f.logs.some(l=>l.includes('acme/repo')&&l.includes('rebuildSnapshot: true')));
 await f.clean();});

test('hostGit clean guard ignores untracked files but refuses staged and unstaged tracked changes', async () => {
  const root = await fsNative.mkdtemp(path.join(os.tmpdir(), 'host-git-clean-'));
  const run = (args) => execFileAsync('git', args, { cwd: root });
  const fs = { exists: async p => { try { await fsNative.lstat(p); return true; } catch { return false; } } };
  const git = hostGit({ fs, exec: { run: (cmd, args, opts) => execFileAsync(cmd, args, opts) } });
  try {
    await run(['init', '-q']);
    await run(['config', 'user.email', 'sandbox-test@example.com']);
    await run(['config', 'user.name', 'Sandbox Test']);
    await fsNative.writeFile(path.join(root, 'tracked.txt'), 'committed\n');
    await run(['add', 'tracked.txt']);
    await run(['commit', '-qm', 'initial']);

    await fsNative.writeFile(path.join(root, 'untracked.txt'), 'one\n');
    await git.assertClean(root);
    await fsNative.mkdir(path.join(root, '.anvil-worktrees', 'x'), { recursive: true });
    await fsNative.writeFile(path.join(root, '.anvil-worktrees', 'x', 'file'), 'worktree\n');
    await git.assertClean(root);

    await fsNative.writeFile(path.join(root, 'tracked.txt'), 'modified\n');
    await assert.rejects(git.assertClean(root), /local repository must be clean .*unstaged/);
    await fsNative.writeFile(path.join(root, 'tracked.txt'), 'committed\n');
    await fsNative.writeFile(path.join(root, 'staged-new.txt'), 'staged\n');
    await run(['add', 'staged-new.txt']);
    await assert.rejects(git.assertClean(root), /local repository must be clean .*staged/);
  } finally { await fsNative.rm(root, { recursive: true, force: true }); }
});

test('sandbox provenance prefers the request address, then the environment fallback, then null', async () => {
  const specified = await fixture();
  try {
    specified.clock.env.ANVIL_SUMMONER_ADDRESS = 'environment-address';
    const result = await specified.run();
    const handoff = JSON.parse(await fsNative.readFile(path.join(result.artifactDir, 'handoff-result.json'), 'utf8'));
    assert.equal(handoff.provenance.summonerAddress, 'session-address');
  } finally { await specified.clean(); }
  for (const [address, expected] of [['fallback-session', 'fallback-session'], [undefined, null]]) {
    const f = await fixture();
    try {
      delete f.req.summonerAddress;
      await fsNative.writeFile(f.request, JSON.stringify(f.req));
      if (address !== undefined) f.clock.env.ANVIL_SUMMONER_ADDRESS = address;
      else delete f.clock.env.ANVIL_SUMMONER_ADDRESS;
      const result = await f.run();
      assert.equal(result.exitCode, 0);
      const handoff = JSON.parse(await fsNative.readFile(path.join(result.artifactDir, 'handoff-result.json'), 'utf8'));
      assert.equal(handoff.provenance.summonerAddress, expected);
    } finally { await f.clean(); }
  }
});

test('stale registry anvil refreshes even when rebuildSnapshot is approved', async () => {
  const current = 'b'.repeat(40);
  const f = await fixture({ registry: [{ snapshotId: 'snapshot-approved', repo: 'acme/repo', lockfileHash: sha, anvilSha: sha }], currentAnvilSha: current, req: { rebuildSnapshot: true } });
  try {
    const result = await f.run();
    assert.equal(result.exitCode, 0);
    assert.equal(f.calls.some(call => call[0] === 'build'), false);
    assert.equal(f.calls.find(call => call[0] === 'create')[1].source.snapshotId, 'snapshot-approved');
    assert.deepEqual(result.anvilRefresh, { from: sha, to: current });
    assert.equal(f.calls.find(c=>c[0]==='create')[1].networkPolicy.allow['registry.npmjs.org'].length, 0);
  } finally { await f.clean(); }
});

test('anvil refresh skips npm ci when package-lock.json is unchanged', async () => {
  const f = await fixture({ registry: [{ snapshotId: 'snapshot-approved', repo: 'acme/repo', lockfileHash: sha, anvilSha: sha }], currentAnvilSha: 'b'.repeat(40), refreshDiffExitCode: 0 });
  try {
    const result = await f.run();assert.equal(result.exitCode,0);
    const refresh=f.calls.find(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('git fetch -q origin'))[1].args.at(-1);
    assert.match(refresh,/git diff --quiet .* -- package-lock\.json/);
    assert.equal(result.anvilRefresh.from,sha);
    assert.equal(f.calls.some(c=>c[0]==='refresh-npmci'),false);
  } finally { await f.clean(); }
});

test('failed anvil refresh exits 4 before anvil and stops the sandbox with sanitized output and rebuild hint', async () => {
  const f = await fixture({ registry: [{ snapshotId: 'snapshot-approved', repo: 'acme/repo', lockfileHash: sha, anvilSha: sha }], currentAnvilSha: 'b'.repeat(40), refreshExitCode: 23, refreshOutput: `${'x'.repeat(700)}V_TOKEN_marker${'y'.repeat(1000)}` });
  try {
    const result = await f.run();assert.equal(result.exitCode,4);
    assert.equal(f.calls.some(isAnvil),false);assert.equal(f.calls.at(-1)[0],'stop');
    const line=f.logs.find(x=>x.includes('anvil refresh failed (23)'));
    assert.ok(line?.includes('[REDACTED]'));assert.ok(line.includes('exactSnapshot: true, rebuildSnapshot: true'));assert.equal(line.includes('V_TOKEN_marker'),false);
    assert.ok(f.logs.some(x=>x.includes('phase anvil-refresh')));
  } finally { await f.clean(); }
});

test('snapshot built in this run never schedules an anvil refresh', async () => {
  const f=await fixture({req:{snapshotId:undefined,exactSnapshot:true,rebuildSnapshot:true},registry:[],currentAnvilSha:'b'.repeat(40),built:{snapshotId:'snapshot-built',lockfileHash:sha,anvilSha:sha}});
  try {
    const result=await f.run();assert.equal(result.exitCode,0);assert.equal(f.calls.some(c=>c[0]==='build'),true);
    assert.equal(f.calls.some(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('git fetch -q origin')),false);
    assert.equal(result.anvilRefresh,undefined);
  } finally { await f.clean(); }
});

test('registered snapshot without anvilSha and pinned snapshot without record do not refresh', async () => {
  for (const registry of [
    [{ snapshotId: 'snapshot-approved', repo: 'acme/repo', lockfileHash: sha }],
    [{ snapshotId: 'other-snapshot', repo: 'acme/repo', lockfileHash: 'other-lock', anvilSha: sha }],
  ]) {
    const f=await fixture({registry,currentAnvilSha:'b'.repeat(40)});
    try { const result=await f.run();assert.equal(result.exitCode,0);assert.equal(f.calls.some(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('git fetch -q origin')),false); }
    finally { await f.clean(); }
  }
});

test('anvil refresh does not run for fresh or unknown current sha and exact-match policy stays unchanged', async () => {
  for (const currentAnvilSha of [sha,undefined]) {
    const f=await fixture({registry:[{snapshotId:'snapshot-approved',repo:'acme/repo',lockfileHash:sha,anvilSha:sha}],currentAnvilSha});
    try {
      const result=await f.run();assert.equal(result.exitCode,0);
      assert.equal(f.calls.some(c=>c[0]==='remote'&&String(c[1].args?.at(-1)).includes('git fetch -q origin')),false);
      assert.deepEqual(Object.keys(f.calls.find(c=>c[0]==='create')[1].networkPolicy.allow).sort(),['ai-gateway.vercel.sh','github.com']);
    } finally { await f.clean(); }
  }
});

test('anvil refresh command rejects non-hex shas and builds the guarded refresh sequence', () => {
  assert.throws(()=>anvilRefreshCommand('not-a-sha','b'.repeat(40)),/40-character hex/);
  assert.throws(()=>anvilRefreshCommand('a'.repeat(40),'b'.repeat(39)+'z'),/40-character hex/);
  const command=anvilRefreshCommand(sha,'b'.repeat(40));
  assert.ok(command.includes(`cd /vercel/anvil && git fetch -q origin '${'b'.repeat(40)}' && git checkout -q --detach '${'b'.repeat(40)}'`));
  assert.ok(command.includes(`git diff --quiet '${sha}' '${'b'.repeat(40)}' -- package-lock.json`));
  assert.ok(command.includes('npm_config_min_release_age=0 npm ci --no-audit --no-fund --offline=false --prefer-offline'));
  assert.ok(command.endsWith('cd / && anvil --help | grep -q -- --gate-timeout'));
});

test('credential expiry message reports remaining and required dispatch minutes', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.match(credentialExpiryMessage(null, 600_000, now), /no Vercel CLI credential found; run `vercel login`/);
  const message = credentialExpiryMessage({ token: 't', expiresAt: new Date(now + 4 * 60_000) }, 600_000, now);
  assert.match(message, /4 minutes left/);
  assert.match(message, /15 minutes/);
  assert.match(message, /lower timeoutMs/);
  assert.match(message, /vercel logout && vercel login/);
});

test('fresh and unknown-current registry anvil shas do not refresh', async () => {
  for (const currentAnvilSha of [sha, undefined]) {
    const f = await fixture({ registry: [{ snapshotId: 'snapshot-approved', repo: 'acme/repo', lockfileHash: sha, anvilSha: sha }], currentAnvilSha });
    try {
      const result = await f.run();
      assert.equal(result.exitCode, 0);
      assert.equal(f.calls.some(call => call[0] === 'remote' && String(call[1].args?.at(-1)).includes('git fetch -q origin')), false);
    } finally { await f.clean(); }
  }
});

test('sandbox runner sources lane env before scoped exports and captures summoner under -R', async () => {
  const root = await fsNative.mkdtemp(path.join(os.tmpdir(), 'summon-golem-runner-'));
  try {
    const home = path.join(root, 'home');
    const lanes = path.join(root, 'lane files');
    await fsNative.mkdir(path.join(home, '.scripts'), { recursive: true });
    await fsNative.mkdir(lanes, { recursive: true });
    const laneEnv = path.join(lanes, 'sandbox.env');
    await fsNative.writeFile(laneEnv, 'export VERCEL_TEAM_ID=from-lane\nexport VERCEL_PROJECT_ID=project-lane\n');
    // Since #74 --sandbox asks the request builder, which a temporary HOME does not have: pass a request and the controller.
    await fsNative.writeFile(path.join(root, 'request.json'), '{}\n');
    const env = { ...process.env, HOME: home, ANVIL_SANDBOX_LANE_ENV: laneEnv, ANVIL_SANDBOX_REQUEST: path.join(root, 'request.json'), ANVIL_SANDBOX_CONTROLLER: CONTROLLER, PATH: process.env.PATH, PI_SESSION_ID: 'id-from-session', PI_SESSION_ADDRESS: '' };
    const { stdout } = await execFileAsync('bash', [SUMMONER, '-R', '-n', '--sandbox', '-e', 'VERCEL_TEAM_ID=from-flag', 'test', 'prompt'], { cwd: process.cwd(), env });
    assert.ok(stdout.includes(`LANE_ENV=${laneEnv.replaceAll(' ', '\\ ')}`));
    assert.match(stdout, /\[\[ ! -r "\$LANE_ENV" \]\] \|\| source "\$LANE_ENV"/);
    assert.match(stdout, /export ANVIL_SUMMONER_ADDRESS=id-from-session/);
    assert.ok(stdout.indexOf('source "$LANE_ENV"') < stdout.indexOf('export VERCEL_TEAM_ID=from-flag'));
    const noAddress = await execFileAsync('bash', [SUMMONER, '-R', '-n', '--sandbox', 'test', 'prompt'], { cwd: process.cwd(), env: { ...env, PI_SESSION_ID: '', PI_SESSION_ADDRESS: '' } });
    assert.equal(noAddress.stdout.includes('export ANVIL_SUMMONER_ADDRESS='), false);
    assert.ok(!stdout.includes('from-lane'), 'runner must source the file, not inline its contents');
  } finally { await fsNative.rm(root, { recursive: true, force: true }); }
});

test('sandbox runner includes refusal and anvil-refresh ping details while non-sandbox runner stays isolated', async () => {
  const root = await fsNative.mkdtemp(path.join(os.tmpdir(), 'summon-golem-ping-'));
  try {
    const home = path.join(root, 'home');
    await fsNative.mkdir(path.join(home, '.scripts'), { recursive: true });
    const bin = path.join(root, 'bin'); await fsNative.mkdir(bin);
    const piPost = path.join(bin, 'pi-post'); await fsNative.writeFile(piPost, '#!/bin/sh\nexit 0\n'); await fsNative.chmod(piPost, 0o755);
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, PI_SESSION_ADDRESS: 'session-address' };
    await fsNative.writeFile(path.join(root, 'request.json'), '{}\n');
    const sandbox = await execFileAsync('bash', [SUMMONER, '-n', '--sandbox', 'test', 'prompt'], { cwd: process.cwd(), env: { ...env, ANVIL_SANDBOX_REQUEST: path.join(root, 'request.json'), ANVIL_SANDBOX_CONTROLLER: CONTROLLER } });
    assert.match(sandbox.stdout, /controller refused the request before dispatch:/);
    assert.match(sandbox.stdout, /grep -a 'controller error:' .*tail -n 1/);
    assert.match(sandbox.stdout, /\$\{verdict:0:300\}/);
    assert.match(sandbox.stdout, /anvilRefresh=/);
    assert.equal(sandbox.stdout.includes('anvilStale='), false);
    const ordinary = await execFileAsync('bash', [SUMMONER, '-R', '-n', 'test', 'prompt'], { cwd: process.cwd(), env });
    assert.equal(ordinary.stdout.includes('controller refused the request before dispatch:'), false);
    assert.equal(ordinary.stdout.includes('anvilRefresh='), false);
    assert.equal(ordinary.stdout.includes('anvilStale='), false);
    assert.equal(ordinary.stdout.includes('LANE_ENV'), false);
    assert.equal(ordinary.stdout.includes('ANVIL_SUMMONER_ADDRESS'), false);
  } finally { await fsNative.rm(root, { recursive: true, force: true }); }
});

test('the spec in the sandbox ends with the no-network note (dotfiles#73)',async()=>{const f=await fixture();await f.run();const files=f.calls.filter(c=>c[0]==='writeFiles').flatMap(c=>c[1]);const spec=files.find(file=>file.path.endsWith('-spec.md'));assert.ok(spec,'spec written');assert.ok(spec.content.endsWith(SANDBOX_SPEC_NOTE));assert.match(spec.content,/Skip every step that needs the network/);await f.clean();});
