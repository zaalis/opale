'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { chromium } = require('playwright');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-prototype-'));
process.env.OPALE_HOME = path.join(temp, 'home');
const vault = path.join(temp, 'vault'); fs.mkdirSync(vault);
const { createOpale } = require('../server.js');
const Board = require('../shared/board.js');
(async () => {
 let child;
 const server = process.env.OPALE_TEST_SERVER ? {
  listen: () => new Promise((resolve, reject) => {
   child = require('node:child_process').spawn(path.resolve(process.env.OPALE_TEST_SERVER), ['--port', '0', '--vault', vault], { env: process.env, windowsHide: true });
   const timeout = setTimeout(() => reject(Error('Démarrage du serveur expiré')), 15000);
   child.once('error', reject); child.once('exit', code => { if (code) reject(Error(`Serveur arrêté : ${code}`)); });
   let output = ''; child.stdout.on('data', chunk => { output += chunk; const hit = /http:\/\/127\.0\.0\.1:(\d+)/.exec(output); if (hit) { clearTimeout(timeout); resolve(Number(hit[1])); } });
  }),
  close: async () => { if (child && child.exitCode === null) { const done = new Promise(resolve => child.once('exit', resolve)); child.kill(); await done; } },
 } : createOpale({ port: 0, vaultPath: vault }); let browser;
 try {
  const port = await server.listen(); browser = await chromium.launch({headless:true, channel:'chrome'});
  const page = await browser.newPage({viewport:{width:1440,height:900}}); const errors=[]; page.on('pageerror', e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}`); await page.waitForSelector('.tabs');
  await page.evaluate(async()=>{ const {app}=await import('/js/core.js'); window.app=app; await app.explorer.newBoard('', 'design'); });
  await page.waitForSelector('.design-mode-switch'); await page.locator('.design-mode-switch').click();
  await page.getByText('Nouvelle maquette interactive (.op)').click(); await page.waitForSelector('.op-panel');
  await page.getByRole('button',{name:'+ Ajouter un écran'}).click();
  await page.evaluate(()=>{const v=app.workspace.activeView; const first=v.doc.elements.find(e=>e.kind==='frame'); const f=window.OpaleBoard.create('frame',{x:first.x+1000,y:first.y,w:800,h:450,data:{title:'Deuxième'}}); const b=window.OpaleBoard.create('shape',{x:first.x+100,y:first.y+100,w:180,h:80,data:{text:'Continuer'}}); v.change(()=>{v.add(f);v.add(b)});v.select([b.id]);});
  await page.getByLabel('Destination de l’interaction').selectOption({label:'Deuxième'});
  await page.waitForFunction(()=>!app.workspace.activeView.unsaved&&!app.workspace.activeView.saving);
  const file=await page.evaluate(()=>app.workspace.activeView.path); assert.match(file,/\.op$/);
  const saved=Board.parse(fs.readFileSync(path.join(vault,file),'utf8')).doc; assert.equal(saved.elements.length,3); assert.equal(saved.elements.find(e=>e.kind==='shape').data.opTarget,saved.elements.find(e=>e.data.title==='Deuxième').id);
  await page.getByRole('button',{name:'▶ Aperçu du prototype'}).click();
  await page.getByRole('button',{name:'Ouvrir Deuxième'}).click(); assert.equal(await page.locator('.op-player-title').textContent(),'Deuxième');
  await page.getByRole('button',{name:'← Retour'}).click(); assert.equal(await page.locator('.op-player-title').textContent(),'Écran 1');
  await page.reload(); await page.waitForSelector('.op-panel'); await page.getByRole('button',{name:'▶ Aperçu du prototype'}).click(); await page.getByRole('button',{name:'Ouvrir Deuxième'}).click(); assert.equal(await page.locator('.op-player-title').textContent(),'Deuxième');
  assert.deepEqual(errors,[]); console.log('PASS création .op, sauvegarde, réouverture, interaction et retour');
 } finally { if(browser) await browser.close(); await server.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
