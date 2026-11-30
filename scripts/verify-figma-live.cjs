const http = require('http');
const {FigmaAccount} = require('../lib/figma-account');
const account = new FigmaAccount({storage:{load:()=>({}),save:()=>{}}});
const server = http.createServer(async(req,res)=>{try { const q = new URL(req.url,'http://127.0.0.1'); await account.finishAuth(Object.fromEntries(q.searchParams)); res.end('Connexion Figma reussie'); const token=await account.accessToken(); const r=await fetch('https://api.figma.com/v1/me',{headers:{Authorization:'Bearer '+token}}); console.log('CONNECTED',r.status); }catch(e){res.end('Connexion impossible');console.log('ERROR',e.message)} finally {server.close()}});
server.listen(0,'127.0.0.1',()=>console.log('AUTH',account.beginAuth(server.address().port)));
setTimeout(()=>server.close(),300000).unref();
