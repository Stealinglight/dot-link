import { cp, mkdir, readFile, writeFile, rm, readdir, lstat } from 'node:fs/promises';
import { resolve, join, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertBetaBuild, assertReleaseBuild, evenReleasedVersions, macReleasedVersions, sourceIdentity, upcomingVersion } from './lib/even-build.mjs';
import { assertProductionHistoryAsset } from './lib/production-history.mjs';
import { codesignSteps, developerIDProblems, developerTeam, findMachO, forbiddenEntitlements, signedExecutables, signingMode } from './lib/mac-signing.mjs';
const root=resolve('.'), output=resolve(process.argv[2] ?? '.runtime/mac-app/Dot Link.app'), contents=join(output,'Contents'), payload=join(contents,'Resources/payload');
if (!output.startsWith(join(root,'.runtime')+'/') || !output.endsWith('/Dot Link.app')) throw new Error('Build output must be a Dot Link.app below .runtime');
const build=JSON.parse(await readFile(join(root,'dist/build-info.txt'),'utf8')), source=sourceIdentity();
const sourceVersion=JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
const minimumOSResult=spawnSync('/usr/bin/plutil',['-extract','LSMinimumSystemVersion','raw','-o','-','native/DotLinkSetup/Info.plist'],{encoding:'utf8'});
const minimumOS=minimumOSResult.stdout.trim();
if(minimumOSResult.status!==0||!/^\d+\.\d+(?:\.\d+)?$/.test(minimumOS))throw new Error('Invalid minimum macOS version');
if(source.branch==='main')assertReleaseBuild(build,sourceVersion,source);
else assertBetaBuild(build,sourceVersion,source,evenReleasedVersions());
const run=(cmd,args)=>{const r=spawnSync(cmd,args,{stdio:'inherit'});if(r.status!==0)throw new Error('Build step failed: '+cmd);};
run(process.execPath,['scripts/localization.mjs']);
run(process.execPath,['scripts/prepare-sparkle.mjs']);
try {
 const info=await readFile(join(contents,'Info.plist'),'utf8');
 if(!info.includes('app.tripsurf.dotlink.mac'))throw new Error('Refusing to replace an unknown app');
 await rm(output,{recursive:true});
}catch(e){if(e.code!=='ENOENT')throw e;}
await mkdir(join(contents,'MacOS'),{recursive:true});await mkdir(payload,{recursive:true});
for(const name of ['package.json','package-lock.json','server','src','dist','localization'])await cp(join(root,name),join(payload,name),{recursive:true});
async function inspectHistoryAssets(directory) {
 for(const entry of await readdir(directory,{withFileTypes:true})) {
  const path=join(directory,entry.name);
  if(entry.isDirectory())await inspectHistoryAssets(path);
  else if(/\.(?:ts|js|json|html|css)$/.test(entry.name))assertProductionHistoryAsset(relative(payload,path),await readFile(path,'utf8'));
 }
}
for(const name of ['server','src','dist','localization'])await inspectHistoryAssets(join(payload,name));
await mkdir(join(payload,'scripts/lib'),{recursive:true});
for(const name of ['mac-setup.mjs','setup-status.mjs','support-status.mjs','manage.mjs','setup.mjs','prepare-tunnel.mjs','beta-pair.mjs','mac-runtime-manifest.json'])await cp(join(root,'scripts',name),join(payload,'scripts',name));
for(const name of ['setup.mjs','setup-failure.mjs','setup-errors.json','service-management.mjs','mac-install.mjs','menu-install.mjs','app-location.mjs','notification-migration.mjs','pairing-status.mjs','pairing-removal.mjs','app-lifecycle.mjs','app-uninstall.mjs','app-update.mjs','update-storage.mjs','update-cleanup-worker.mjs','update-exit-recovery.mjs','update-host-restart.mjs'])await cp(join(root,'scripts/lib',name),join(payload,'scripts/lib',name));
await mkdir(join(payload,'.runtime'),{recursive:true});
await cp(join(root,'.runtime/vendor/runtime/bin'),join(payload,'.runtime/bin'),{recursive:true});
await cp(join(root,'.runtime/vendor/runtime/licenses'),join(contents,'Resources/licenses'),{recursive:true});
await mkdir(join(payload,'docs'),{recursive:true});
const publicDocs=join(root,'docs');
for(const name of ['setup.md','privacy.md'])await cp(join(publicDocs,name),join(payload,'docs',name));
await cp(join(root,'LICENSE'),join(contents,'Resources/licenses/Dot-Link-LICENSE.txt'));
await cp(join(root,'NOTICE'),join(contents,'Resources/licenses/Dot-Link-NOTICE.txt'));
await cp(join(root,'distribution/licenses'),join(contents,'Resources/licenses/additional'),{recursive:true});
const copied=new Set();
async function copyDependency(name,from=root){
 let path=join(from,'node_modules',name);
 try{await lstat(join(path,'package.json'));}catch{path=join(root,'node_modules',name);}
 const relative=path.slice(root.length+1);if(copied.has(relative))return;copied.add(relative);
 const dest=join(payload,relative);await mkdir(dirname(dest),{recursive:true});
 if(name==='h5wasm'){
  // Ship only the unmodified in-memory ESM decoder. The Node host-filesystem
  // build, browser bundle, development sources and upstream test HDFs are unused.
  await mkdir(join(dest,'dist'),{recursive:true});
  for(const file of ['package.json','LICENSE.txt','dist/esm'])await cp(join(path,file),join(dest,file),{recursive:true});
  await cp(join(path,'LICENSE.txt'),join(contents,'Resources/licenses/additional/h5wasm-LICENSE.txt'));
 }else await cp(path,dest,{recursive:true});
 const meta=JSON.parse(await readFile(join(path,'package.json'),'utf8'));
 for(const dep of Object.keys(meta.dependencies??{}))await copyDependency(dep,path);
}
const pkg=JSON.parse(await readFile('package.json','utf8'));
for(const name of [...Object.keys(pkg.dependencies),'qrcode'])await copyDependency(name);
// A bundle may contain runtime binaries, never the operator's runtime state.
const runtimeEntries=await readdir(join(payload,'.runtime'));if(runtimeEntries.join(',')!=='bin')throw new Error('Unexpected bundled runtime data');
const update=JSON.parse(await readFile('config/mac-update.json','utf8'));
const sdk=resolve('.runtime/vendor/sparkle-'+update.sparkle.version);
await mkdir(join(contents,'Frameworks'),{recursive:true});
await cp(join(sdk,'Sparkle.framework'),join(contents,'Frameworks/Sparkle.framework'),{recursive:true,verbatimSymlinks:true});
await cp(join(sdk,'LICENSE'),join(contents,'Resources/licenses/Sparkle.txt'));
const info=join(contents,'Info.plist');
await cp('native/DotLinkSetup/Info.plist',info);
run('/usr/libexec/PlistBuddy',['-c',`Set :DotLinkBeta ${build.channel==='beta'?'true':'false'}`,info]);
// A Beta previews the next Mac version; CFBundleVersion stays, so the following formal release still updates it.
if(build.channel==='beta'){
 const current=spawnSync('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',info],{encoding:'utf8'}).stdout.trim();
 run('/usr/libexec/PlistBuddy',['-c',`Set :CFBundleShortVersionString ${upcomingVersion(current,macReleasedVersions(await readFile(join(root,'updates/mac/appcast.xml'),'utf8')))}`,info]);
}
for(const [key,type,value] of [
 ['SUFeedURL','string',`https://raw.githubusercontent.com/${update.repository}/${update.branch}/${update.feedPath}`],
 ['SUPublicEDKey','string',update.publicKey],['SURequireSignedFeed','bool','YES'],['SUVerifyUpdateBeforeExtraction','bool','YES'],
 // Dot Link ships only .app updates; refuse package (.pkg) updates outright (Sparkle 2.11, GHSA-gcjm-h3jh-p2vc).
 ['SUAllowsPackageUpdates','bool','NO'],
 ['DotLinkAutomaticUpdatesEnabled','bool',update.automaticUpdatesEnabled === true ? 'YES' : 'NO'],
 ['SUEnableAutomaticChecks','bool',update.automaticUpdatesEnabled === true ? 'YES' : 'NO'],['SUAutomaticallyUpdate','bool','NO'],['SUScheduledCheckInterval','integer','21600'],
 ['DotLinkUpdateRepository','string',update.downloadRepository ?? update.repository]
])run('/usr/libexec/PlistBuddy',['-c',`Add :${key} ${type} ${value}`,info]);
await cp('assets/brand/orbit/DotLink.icns',join(contents,'Resources/DotLink.icns'));
await mkdir('.runtime/swift-module-cache',{recursive:true});
run('/usr/bin/xcrun',['swiftc','-O','-module-cache-path',resolve('.runtime/swift-module-cache'),'-target',`arm64-apple-macos${minimumOS}`,'-framework','AppKit','-framework','ApplicationServices','-framework','UserNotifications','-F',sdk,'-framework','Sparkle','-Xlinker','-rpath','-Xlinker','@executable_path/../Frameworks','native/DotLinkSetup/Localization.swift','native/DotLinkSetup/STTProvider.swift','native/DotLinkSetup/STTSettings.swift','native/DotLinkSetup/HealthcareSettings.swift','native/DotLinkSetup/SwitchBotCredentials.swift','native/DotLinkSetup/SwitchBotSettings.swift','native/DotLinkSetup/STTCredentials.swift','native/DotLinkSetup/HistoryArchiveKey.swift','native/DotLinkSetup/UpdateProgressWindow.swift','native/DotLinkSetup/AppUpdater.swift','native/NotificationMenu/DotStatus.swift','native/NotificationMenu/NotificationProbeResult.swift','native/DotLinkSetup/NotificationReader.swift','native/DotLinkSetup/NotificationForwarder.swift','native/DotLinkSetup/NotificationStructureProbe.swift','native/DotLinkSetup/NotificationController.swift','native/DotLinkSetup/SetupFailure.swift','native/DotLinkSetup/SupportStatus.swift','native/DotLinkSetup/WindowLayout.swift','native/DotLinkSetup/main.swift','-o',join(contents,'MacOS/DotLink')]);
const signing=signingMode(process.env);
if(signing.mode==='developer-id'){
 // Notarization requires every Mach-O file to carry this signature.
 const unexpected=(await findMachO(output)).filter(path=>!signedExecutables().includes(path));
 if(unexpected.length)throw new Error('Unsigned executable files in the bundle: '+unexpected.join(', '));
}
for(const args of codesignSteps(output,signing,resolve('native/DotLinkSetup/node-runtime.entitlements')))run('/usr/bin/codesign',args);
run('/usr/bin/codesign',['--verify','--deep','--strict',output]);
if(signing.mode==='developer-id'){
 const team=developerTeam(update);
 for(const path of signedExecutables()){
  const display=spawnSync('/usr/bin/codesign',['-dvv',join(output,path)],{encoding:'utf8'});
  const problems=display.status===0?developerIDProblems(display.stderr,team):['unreadable signature'];
  const entitlements=spawnSync('/usr/bin/codesign',['-d','--entitlements','-','--xml',join(output,path)],{encoding:'utf8'}).stdout;
  problems.push(...forbiddenEntitlements(entitlements).map(key=>'carries '+key));
  if(problems.length)throw new Error(`${path}: ${problems.join('; ')}`);
 }
}
const scope=signing.mode==='developer-id'?'Developer ID signed; notarize with scripts/notarize-mac-app.mjs before distribution':'Local test build; not notarized or publicly distributed';
console.log(JSON.stringify({app:output,architecture:'arm64',runtimePackages:copied.size,signing:signing.mode,scope}));
