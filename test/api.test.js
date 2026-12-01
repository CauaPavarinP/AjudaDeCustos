// Testes automáticos do sistema. Rode com: npm test   (no Windows: npm.cmd test)
//
// Sobem o servidor numa porta separada, SEMPRE em memória: as variáveis do Google, do Cloudinary e de
// produção são zeradas abaixo, então nada é gravado na planilha real nem no Cloudinary, mesmo que exista
// um arquivo .env com as credenciais.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { paraNumero } = require('../services/store');
const { lerDataUrl, assinar } = require('../services/fotos');

const PORTA = 3900 + Math.floor(Math.random() * 90);
const B = `http://localhost:${PORTA}`;
let servidor;

before(async () => {
  const env = {
    ...process.env, PORT: String(PORTA),
    // vazias de propósito: o dotenv não sobrescreve variáveis já definidas
    NODE_ENV: '', SPREADSHEET_ID: '', GOOGLE_SERVICE_ACCOUNT_EMAIL: '', GOOGLE_PRIVATE_KEY: '',
    CLOUDINARY_URL: '', SESSION_SECRET: '', ADMIN_USER: '', ADMIN_PASSWORD: '', ADMIN_NOME: '',
    SUPORTE_USER: 'suporte', SUPORTE_PASSWORD: 'suporte-teste-123', SUPORTE_NOME: 'Cauã',
  };
  servidor = spawn(process.execPath, [path.join(__dirname, '..', 'app.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, falha) => {
    const t = setTimeout(() => falha(new Error('O servidor não subiu em 10 s')), 10000);
    servidor.stdout.on('data', d => { if (String(d).includes('rodando')) { clearTimeout(t); ok(); } });
    servidor.on('exit', c => falha(new Error('O servidor parou (código ' + c + ')')));
  });
});
after(() => servidor && servidor.kill());

// Cliente simples que guarda o cookie de sessão (como um navegador)
function cliente(base = B) { // base: outro servidor (usado num teste com configuração própria)
  let cookie = '';
  const chamar = async (metodo, url, corpo) => {
    const r = await fetch(base + url, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const novo = r.headers.get('set-cookie');
    if (novo) cookie = novo.split(';')[0].endsWith('=') ? '' : novo.split(';')[0];
    const tipo = r.headers.get('content-type') || '';
    const dados = tipo.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, dados, headers: r.headers };
  };
  return {
    get: url => chamar('GET', url), post: (url, c) => chamar('POST', url, c || {}),
    put: (url, c) => chamar('PUT', url, c || {}), del: url => chamar('DELETE', url),
    setCookie: c => { cookie = c; }, get cookie() { return cookie; },
  };
}
const fotoFake = () => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64');
const ontem = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

async function adminLogado() {
  const a = cliente();
  assert.equal((await a.post('/api/admin/login', { usuario: 'admin', senha: 'admin' })).status, 200);
  return a;
}
let seq = 0;
async function novoColaborador(a, funcao = 'Vendedor') {
  const usuario = 'teste' + (++seq) + Date.now().toString(36);
  const r = await a.post('/api/admin/colaboradores', { nome: 'Colab ' + usuario, usuario, funcao });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  const c = cliente();
  assert.equal((await c.post('/api/login', { usuario, senha: r.dados.senhaTemporaria })).status, 200);
  return { c, id: r.dados.id, usuario, senha: r.dados.senhaTemporaria };
}

// ---------------- funções puras ----------------
test('paraNumero entende ponto e vírgula', () => {
  assert.equal(paraNumero('186,40'), 186.4);
  assert.equal(paraNumero('1.234,50'), 1234.5);
  assert.equal(paraNumero('1,234.50'), 1234.5);
  assert.equal(paraNumero('R$ 12'), 12);
  assert.equal(paraNumero(''), 0);
  assert.equal(paraNumero('abc'), 0);
});
test('assinatura do Cloudinary segue o formato documentado', () => {
  // parâmetros em ordem alfabética + segredo, SHA-1
  const esperado = require('node:crypto').createHash('sha1').update('public_id=a&timestamp=1&type=authenticated' + 'seg').digest('hex');
  assert.equal(assinar({ type: 'authenticated', timestamp: 1, public_id: 'a' }, 'seg'), esperado);
});
test('foto: só aceita JPEG válido', () => {
  assert.ok(lerDataUrl(fotoFake()).buf);
  assert.ok(lerDataUrl('data:image/png;base64,AAAA').erro);
  assert.ok(lerDataUrl('data:image/jpeg;base64,' + Buffer.alloc(300).toString('base64')).erro);
});

// ---------------- servidor ----------------
test('health e versão', async () => {
  const r = await cliente().get('/health');
  assert.equal(r.dados.armazenamento, 'memoria');
  assert.ok(r.headers.get('x-versao'));
});

test('login do painel: senha errada recusa, cookie adulterado não entra', async () => {
  const x = cliente();
  assert.equal((await x.post('/api/admin/login', { usuario: 'admin', senha: 'errada' })).status, 401);
  x.setCookie('ajudacusto.s=eyJhIjoxfQ.assinaturafalsa');
  assert.equal((await x.get('/api/admin/me')).status, 401);
  const a = await adminLogado();
  assert.equal((await a.get('/api/admin/me')).status, 200);
});

test('cadastro de colaborador: usuário repetido é recusado', async () => {
  const a = await adminLogado();
  const { usuario } = await novoColaborador(a);
  const r = await a.post('/api/admin/colaboradores', { nome: 'Outro', usuario, funcao: 'Vendedor' });
  assert.equal(r.status, 400);
});

test('colaborador: telefone, cidade e UF (opcionais) são guardados; UF fora da lista é recusada', async () => {
  const a = await adminLogado();
  const usuario = 'contato' + Date.now().toString(36);
  const r = await a.post('/api/admin/colaboradores', { nome: 'Com Contato', usuario, funcao: 'Vendedor', telefone: ' (47) 99725-0379 ', cidade: 'Porto Alegre', uf: 'rs' });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.deepEqual([r.dados.telefone, r.dados.cidade, r.dados.uf], ['(47) 99725-0379', 'Porto Alegre', 'RS']);
  const lista = (await a.get('/api/admin/dados')).dados.colaboradores.find(c => c.id === r.dados.id);
  assert.equal(lista.cidade, 'Porto Alegre');
  assert.equal((await a.post('/api/admin/colaboradores', { nome: 'UF Errada', usuario: usuario + 'x', funcao: 'Vendedor', uf: 'XX' })).status, 400);
  const sem = await a.post('/api/admin/colaboradores', { nome: 'Sem Contato', usuario: usuario + 'y', funcao: 'Vendedor' });
  assert.deepEqual([sem.dados.telefone, sem.dados.cidade, sem.dados.uf], ['', '', '']);
});

test('colaborador: dados bancários (opcionais) vão para o painel, não para o app; CPF inválido é recusado', async () => {
  const a = await adminLogado();
  const usuario = 'banco' + Date.now().toString(36);
  const r = await a.post('/api/admin/colaboradores', { nome: 'Com Banco', usuario, funcao: 'Vendedor', banco: 'Banco Teste', agencia: '0001', conta: '1234-5', cpf: '12345678909', pix: 'chave-teste' });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.deepEqual([r.dados.banco, r.dados.agencia, r.dados.conta, r.dados.cpf, r.dados.pix], ['Banco Teste', '0001', '1234-5', '123.456.789-09', 'chave-teste']);
  const noPainel = (await a.get('/api/admin/dados')).dados.colaboradores.find(c => c.id === r.dados.id);
  assert.equal(noPainel.cpf, '123.456.789-09');
  const c = cliente();
  assert.equal((await c.post('/api/login', { usuario, senha: r.dados.senhaTemporaria })).status, 200);
  const me = (await c.get('/api/me')).dados;
  assert.ok(!('cpf' in me) && !('conta' in me) && !('pix' in me), JSON.stringify(me));
  assert.equal((await a.post('/api/admin/colaboradores', { nome: 'CPF Errado', usuario: usuario + 'x', funcao: 'Vendedor', cpf: '123.456.789-00' })).status, 400);
});

test('colaborador: editar sem mandar os dados bancários não apaga os que já existem', async () => {
  const a = await adminLogado();
  const usuario = 'mantem' + Date.now().toString(36);
  const r = await a.post('/api/admin/colaboradores', { nome: 'Mantém Banco', usuario, funcao: 'Vendedor', banco: 'Banco Teste', pix: 'chave-teste', cidade: 'Lins' });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  const e = await a.put('/api/admin/colaboradores/' + r.dados.id, { nome: 'Mantém Banco 2', usuario, funcao: 'Vendedor' });
  assert.equal(e.status, 200, JSON.stringify(e.dados));
  const col = (await a.get('/api/admin/dados')).dados.colaboradores.find(c => c.id === r.dados.id);
  assert.deepEqual([col.nome, col.banco, col.pix, col.cidade], ['Mantém Banco 2', 'Banco Teste', 'chave-teste', 'Lins']);
  // mandando o campo vazio, apaga (é assim que o painel limpa um campo)
  await a.put('/api/admin/colaboradores/' + r.dados.id, { nome: 'Mantém Banco 2', usuario, funcao: 'Vendedor', pix: '' });
  assert.equal((await a.get('/api/admin/dados')).dados.colaboradores.find(c => c.id === r.dados.id).pix, '');
});

test('período: o colaborador fecha, a despesa enviada trava, só paga depois de analisar, reabrir e desfazer', async () => {
  const a = await adminLogado();
  const { c, id } = await novoColaborador(a);
  const nova = async (data, valor) => (await c.post('/api/despesas', { data, categoria: 'Hotel', valor })).dados;
  assert.equal((await c.post('/api/periodos/fechar')).status, 400); // nada para enviar
  const d1 = await nova('2026-10-18', 100);
  const d2 = await nova('2026-10-27', 50);
  const d3 = await nova('2026-10-20', 9);
  await a.post(`/api/admin/despesas/${d3.id}/recusar`); // recusada não entra
  assert.equal((await c.get('/api/despesas')).dados.find(x => x.id === d1.id).periodo, null); // ainda não enviada
  const f = await c.post('/api/periodos/fechar');
  assert.equal(f.status, 201, JSON.stringify(f.dados));
  assert.equal(f.dados.notas, 2);
  assert.deepEqual([f.dados.periodo.dataInicial, f.dados.periodo.dataFinal, f.dados.periodo.status], ['2026-10-18', '2026-10-27', 'Enviado']);
  const pid = f.dados.periodo.id;
  assert.equal((await c.post('/api/periodos/fechar')).status, 400); // nada novo para enviar
  // enviada: o colaborador não exclui nem troca a foto
  assert.equal((await c.del(`/api/despesas/${d1.id}`)).status, 400);
  assert.equal((await c.get('/api/despesas')).dados.find(x => x.id === d1.id).periodo.status, 'Enviado');
  // pagar: só depois de analisar todas
  const pagar = () => a.post(`/api/admin/periodos/${pid}/pagar`);
  assert.equal((await pagar()).status, 400);
  await a.post(`/api/admin/despesas/${d1.id}/aprovar`);
  await a.post(`/api/admin/despesas/${d2.id}/recusar`);
  const pg = await pagar();
  assert.equal(pg.status, 200, JSON.stringify(pg.dados));
  assert.equal(pg.dados.periodo.valorPago, 100); // só a aprovada
  assert.equal((await pagar()).status, 409); // já pago
  assert.equal((await a.post(`/api/admin/despesas/${d1.id}/reabrir`)).status, 400); // período pago: não muda
  assert.equal((await a.post(`/api/admin/periodos/${pid}/reabrir`)).status, 409); // pago não reabre
  assert.equal((await c.get('/api/despesas')).dados.find(x => x.id === d1.id).periodo.status, 'Pago');
  // despesa lançada depois entra no próximo período
  const d4 = await nova('2026-10-28', 7);
  const f2 = await c.post('/api/periodos/fechar');
  assert.equal(f2.dados.notas, 1);
  // desfazer o pagamento: volta a Enviado; reabrir: as despesas voltam a "não enviadas"
  assert.equal((await a.post(`/api/admin/periodos/${pid}/desfazer-pagamento`)).status, 200);
  assert.equal((await a.get('/api/admin/dados')).dados.periodos.find(p => p.id === pid).status, 'Enviado');
  assert.equal((await a.post(`/api/admin/periodos/${pid}/reabrir`)).status, 200);
  const dados = (await a.get('/api/admin/dados')).dados;
  assert.ok(!dados.periodos.some(p => p.id === pid));
  assert.ok(!dados.despesas.find(x => x.id === d1.id).periodoId);
  // o Maurício fecha pelo colaborador
  const f3 = await a.post('/api/admin/periodos/fechar', { colaboradorId: id });
  assert.equal(f3.status, 201);
  assert.equal(f3.dados.periodo.fechadoPor, 'Maurício');
  assert.equal((await a.get('/api/admin/dados')).dados.despesas.find(x => x.id === d4.id).periodoId, f2.dados.periodo.id); // a d4 continua no período dela
});

test('período: fechar e aprovar ao mesmo tempo, e fechar duas vezes, não se cruzam', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const x = (await c.post('/api/despesas', { data: '2026-10-13', categoria: 'Hotel', valor: 10 })).dados;
  await c.post('/api/despesas', { data: '2026-10-14', categoria: 'Hotel', valor: 7 });
  const [ap, f1, f2] = await Promise.all([a.post(`/api/admin/despesas/${x.id}/aprovar`), c.post('/api/periodos/fechar'), c.post('/api/periodos/fechar')]);
  assert.deepEqual([f1.status, f2.status].sort(), [201, 400]); // um período só
  assert.ok([200, 409].includes(ap.status));
  const dados = (await a.get('/api/admin/dados')).dados;
  const per = dados.periodos.filter(p => p.colaboradorId === x.colaboradorId);
  assert.equal(per.length, 1);
  assert.equal(dados.despesas.filter(d => d.periodoId === per[0].id).length, 2);
});

// Servidor separado com o início do controle de pagamentos no futuro: tudo o que for lançado conta como "antigo"
test('período: despesas aprovadas antes do controle não entram sozinhas; o Maurício decide', async () => {
  const porta = PORTA + 100, b2 = `http://localhost:${porta}`;
  const env = { ...process.env, PORT: String(porta), NODE_ENV: '', SPREADSHEET_ID: '', GOOGLE_SERVICE_ACCOUNT_EMAIL: '', GOOGLE_PRIVATE_KEY: '',
    CLOUDINARY_URL: '', SESSION_SECRET: '', ADMIN_USER: '', ADMIN_PASSWORD: '', ADMIN_NOME: '', SUPORTE_USER: '', SUPORTE_PASSWORD: '', INICIO_PERIODOS: '2999-01-01T00:00:00.000Z' };
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'app.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((ok, falha) => { const t = setTimeout(() => falha(new Error('não subiu')), 10000); srv.stdout.on('data', x => { if (String(x).includes('rodando')) { clearTimeout(t); ok(); } }); });
    const a = cliente(b2), c = cliente(b2);
    await a.post('/api/admin/login', { usuario: 'admin', senha: 'admin' });
    const col = (await a.post('/api/admin/colaboradores', { nome: 'Antigo Teste', usuario: 'antigo.teste', funcao: 'Vendedor' })).dados;
    await c.post('/api/login', { usuario: 'antigo.teste', senha: col.senhaTemporaria });
    const d1 = (await c.post('/api/despesas', { data: '2026-10-06', categoria: 'Hotel', valor: 40 })).dados;
    await a.post(`/api/admin/despesas/${d1.id}/aprovar`);
    assert.equal((await c.get('/api/despesas')).dados.find(x => x.id === d1.id).periodo.status, 'Anterior');
    assert.equal((await c.post('/api/periodos/fechar')).status, 400); // antiga não entra sozinha no período
    const pagas = await a.post('/api/admin/periodos/antigas', { colaboradorId: col.id, jaPagas: true });
    assert.equal(pagas.status, 201, JSON.stringify(pagas.dados));
    assert.equal(pagas.dados.pagamento.valorPago, 40);
    // desfazer o "pago antes do sistema" devolve para as antigas; "Incluir para pagar" vira um período Enviado
    assert.equal((await a.post(`/api/admin/periodos/${pagas.dados.pagamento.id}/desfazer-pagamento`)).status, 200);
    const inc = await a.post('/api/admin/periodos/antigas', { colaboradorId: col.id });
    assert.equal(inc.status, 201, JSON.stringify(inc.dados));
    assert.equal(inc.dados.periodo.status, 'Enviado');
    const pg = await a.post(`/api/admin/periodos/${inc.dados.periodo.id}/pagar`);
    assert.equal(pg.status, 200, JSON.stringify(pg.dados));
    assert.equal(pg.dados.periodo.valorPago, 40);
    // reabrir: as antigas voltam como "não enviadas" (liberadas), sem cair na caixa das antigas de novo
    await a.post(`/api/admin/periodos/${inc.dados.periodo.id}/desfazer-pagamento`);
    assert.equal((await a.post(`/api/admin/periodos/${inc.dados.periodo.id}/reabrir`)).status, 200);
    assert.equal((await c.get('/api/despesas')).dados.find(x => x.id === d1.id).periodo, null);
    assert.equal((await c.post('/api/periodos/fechar')).status, 201);
  } finally { srv.kill(); }
});

test('despesa: validações', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const amanha = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Nada', valor: 10 })).status, 400);
  assert.equal((await c.post('/api/despesas', { data: amanha, categoria: 'Hotel', valor: 10 })).status, 400);
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Outros', valor: 10 })).status, 400);
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 0 })).status, 400);
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 99999 })).status, 400);
  // data com texto sobrando depois não é cortada e aceita
  assert.equal((await c.post('/api/despesas', { data: ontem() + 'xyz', categoria: 'Hotel', valor: 10 })).status, 400);
  // valor só como número: texto como "0.500" não vira R$ 500
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: '0.500' })).status, 400);
  assert.equal((await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: '10' })).status, 400);
});

test('fluxo completo: envia com foto, aprova, desfaz, exclui', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const outro = (await novoColaborador(a)).c;

  const d = (await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 45.5, foto: fotoFake() })).dados;
  assert.equal(d.status, 'Em análise');
  assert.equal(d.foto, true, 'a tela recebe só "tem foto", não a referência');

  // foto: dono e painel veem; outro colaborador e anônimo não
  const f = await c.get(`/api/despesas/${d.id}/foto`);
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'image/jpeg');
  assert.equal((await a.get(`/api/admin/despesas/${d.id}/foto`)).status, 200);
  assert.equal((await outro.get(`/api/despesas/${d.id}/foto`)).status, 404);
  assert.equal((await cliente().get(`/api/admin/despesas/${d.id}/foto`)).status, 401);

  // aprova -> colaborador não pode mais excluir
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/aprovar`)).dados.status, 'Aprovada');
  assert.equal((await c.del(`/api/despesas/${d.id}`)).status, 400);
  // desfaz -> volta para análise -> pode excluir
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/reabrir`)).dados.status, 'Em análise');
  assert.equal((await c.del(`/api/despesas/${d.id}`)).status, 200);
  assert.equal((await c.get('/api/despesas')).dados.length, 0);
});

test('troca de senha desconecta os outros aparelhos', async () => {
  const a = await adminLogado();
  const { c, usuario, senha, id } = await novoColaborador(a);
  const segundo = cliente();
  await segundo.post('/api/login', { usuario, senha });
  // o colaborador troca a senha no aparelho 1: ele continua, o aparelho 2 cai
  assert.equal((await c.post('/api/me/senha', { atual: senha, nova: 'novasenha1' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  assert.equal((await segundo.get('/api/me')).status, 401);
  // "Nova senha" pelo painel derruba também o aparelho 1
  await a.put('/api/admin/colaboradores/' + id, { novaSenha: true });
  assert.equal((await c.get('/api/me')).status, 401);
});

test('travas de exclusão: colaborador com histórico e função em uso', async () => {
  const a = await adminLogado();
  await a.post('/api/admin/funcoes', { nome: 'Função Teste' });
  const { c, id } = await novoColaborador(a, 'Função Teste');
  await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 10 });
  assert.equal((await a.del('/api/admin/colaboradores/' + id)).status, 400);
  assert.equal((await a.del('/api/admin/funcoes/' + encodeURIComponent('Função Teste'))).status, 400);
  // sem histórico: pode excluir
  const livre = await novoColaborador(a);
  assert.equal((await a.del('/api/admin/colaboradores/' + livre.id)).status, 200);
});

test('organizar período (só o suporte): juntar, separar e criar com as notas marcadas', async () => {
  const a = await adminLogado();
  const sup = cliente();
  assert.equal((await sup.post('/api/admin/login', { usuario: 'suporte', senha: 'suporte-teste-123' })).status, 200);
  const { c, id } = await novoColaborador(a);
  const { c: outro } = await novoColaborador(a);
  const dia = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const lanca = async (n, v) => (await c.post('/api/despesas', { data: dia(n), categoria: 'Hotel', valor: v })).dados;
  const dados = async () => (await a.get('/api/admin/dados')).dados;
  // dois períodos que deveriam ser um só
  const n1 = await lanca(9, 10), n2 = await lanca(8, 20);
  const p1 = (await c.post('/api/periodos/fechar')).dados.periodo;
  const n3 = await lanca(7, 30), n4 = await lanca(2, 40);
  const p2 = (await c.post('/api/periodos/fechar')).dados.periodo;
  // o administrador não pode; colaborador também não
  assert.equal((await a.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n1.id, n3.id] })).status, 403);
  assert.equal((await c.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n1.id] })).status, 401);
  // um período inteiro sozinho: nada a mudar
  assert.equal((await sup.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n1.id, n2.id] })).status, 400);
  // nota de outro colaborador
  const alheia = (await outro.post('/api/despesas', { data: dia(1), categoria: 'Hotel', valor: 5 })).dados;
  assert.equal((await sup.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n1.id, alheia.id] })).status, 409);
  // juntar: as 3 primeiras num período só; o p1 fica vazio e é apagado; o p2 fica só com a n4 e a data dela
  const r = await sup.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n1.id, n2.id, n3.id] });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.deepEqual([r.dados.notas, r.dados.periodosApagados, r.dados.periodo.dataInicial, r.dados.periodo.dataFinal, r.dados.periodo.fechadoPor], [3, 1, dia(9), dia(7), 'Cauã']);
  let d = await dados();
  assert.ok(!d.periodos.some(p => p.id === p1.id), 'período vazio apagado');
  const resto = d.periodos.find(p => p.id === p2.id);
  assert.deepEqual([resto.dataInicial, resto.dataFinal], [dia(2), dia(2)], 'datas ajustadas');
  assert.deepEqual([n1, n2, n3].map(n => d.despesas.find(x => x.id === n.id).periodoId), [r.dados.periodo.id, r.dados.periodo.id, r.dados.periodo.id]);
  assert.deepEqual([n1, n2, n3].map(n => d.despesas.find(x => x.id === n.id).status), ['Em análise', 'Em análise', 'Em análise'], 'status não muda');
  // período pago não entra
  await a.post(`/api/admin/despesas/${n4.id}/aprovar`);
  await a.post(`/api/admin/periodos/${p2.id}/pagar`);
  const n5 = await lanca(1, 50);
  assert.equal((await sup.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n4.id, n5.id] })).status, 400);
  // criar com uma não enviada + uma de período aberto
  const r2 = await sup.post('/api/admin/periodos/organizar', { colaboradorId: id, despesas: [n3.id, n5.id] });
  assert.equal(r2.status, 201, JSON.stringify(r2.dados));
  d = await dados();
  assert.equal(d.despesas.find(x => x.id === n5.id).periodoId, r2.dados.periodo.id);
  assert.equal(d.periodos.find(p => p.id === r.dados.periodo.id).dataFinal, dia(8), 'o período de onde a n3 saiu termina na n2');
});

test('categoria Transp/Pedágio e mudar a categoria de uma despesa pelo painel', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  assert.ok((await c.get('/api/categorias')).dados.some(x => x.nome === 'Transp/Pedágio' && x.chave === 'transporte'));
  // app aberto com o nome antigo ainda funciona e grava com o nome novo
  const antigo = (await c.post('/api/despesas', { data: ontem(), categoria: 'Transporte', valor: 12 })).dados;
  assert.equal(antigo.categoria, 'Transp/Pedágio');
  // pedágio lançado em "Outros", aprovado e pago: o admin muda a categoria sem mexer em valor, status ou período
  const d = (await c.post('/api/despesas', { data: ontem(), categoria: 'Outros', valor: 7.5, observacao: 'pedágio' })).dados;
  await a.post(`/api/admin/despesas/${d.id}/aprovar`);
  // o administrador (Maurício) não pode mudar a categoria; só o login de suporte
  assert.equal((await a.put(`/api/admin/despesas/${d.id}/categoria`, { categoria: 'Transp/Pedágio' })).status, 403);
  assert.equal((await a.get('/api/admin/me')).dados.suporte, false);
  const sup = cliente();
  assert.equal((await sup.post('/api/admin/login', { usuario: 'suporte', senha: 'errada' })).status, 401);
  assert.equal((await sup.post('/api/admin/login', { usuario: 'suporte', senha: 'suporte-teste-123' })).status, 200);
  assert.deepEqual((await sup.get('/api/admin/me')).dados, { nome: 'Cauã', suporte: true });
  const r = await sup.put(`/api/admin/despesas/${d.id}/categoria`, { categoria: 'Transp/Pedágio' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.deepEqual([r.dados.categoria, r.dados.valor, r.dados.status], ['Transp/Pedágio', 7.5, 'Aprovada']);
  assert.equal((await sup.put(`/api/admin/despesas/${d.id}/categoria`, { categoria: 'Nada' })).status, 400);
  assert.equal((await sup.put('/api/admin/despesas/naoexiste/categoria', { categoria: 'Hotel' })).status, 404);
  // "Outros" exige observação
  assert.equal((await sup.put(`/api/admin/despesas/${antigo.id}/categoria`, { categoria: 'Outros' })).status, 400);
  // o suporte faz o resto do painel com o próprio nome
  const d2 = (await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 3 })).dados;
  assert.equal((await sup.post(`/api/admin/despesas/${d2.id}/aprovar`)).dados.avaliadoPor, 'Cauã');
  // erros no login de suporte não travam o administrador
  const x = cliente();
  for (let i = 0; i < 6; i++) await x.post('/api/admin/login', { usuario: 'suporte', senha: 'errada' + i });
  assert.equal((await x.post('/api/admin/login', { usuario: 'admin', senha: 'admin' })).status, 200);
  // colaborador não pode mudar
  assert.equal((await c.put(`/api/admin/despesas/${d.id}/categoria`, { categoria: 'Hotel' })).status, 401);
});

test('nota recusada: o colaborador corrige e reenvia, ou exclui', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const { c: outro } = await novoColaborador(a);
  const dia = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  // 1) recusada antes de enviar: corrige tudo e volta para "Em análise"
  const d1 = (await c.post('/api/despesas', { data: dia(2), categoria: 'Outros', valor: 50, observacao: 'x' })).dados;
  assert.equal((await c.put(`/api/despesas/${d1.id}/reenviar`, { data: dia(2), categoria: 'Hotel', valor: 10 })).status, 400, 'só recusada');
  await a.post(`/api/admin/despesas/${d1.id}/recusar`);
  assert.equal((await outro.put(`/api/despesas/${d1.id}/reenviar`, { data: dia(2), categoria: 'Hotel', valor: 10 })).status, 404, 'de outro colaborador');
  assert.equal((await c.put(`/api/despesas/${d1.id}/reenviar`, { data: dia(2), categoria: 'Hotel', valor: 0 })).status, 400, 'mesmas validações');
  const r1 = await c.put(`/api/despesas/${d1.id}/reenviar`, { data: dia(3), categoria: 'Transp/Pedágio', valor: 45.5, observacao: 'pedágio', foto: fotoFake() });
  assert.equal(r1.status, 200, JSON.stringify(r1.dados));
  assert.deepEqual([r1.dados.status, r1.dados.categoria, r1.dados.valor, r1.dados.data, r1.dados.avaliadoPor, r1.dados.foto], ['Em análise', 'Transp/Pedágio', 45.5, dia(3), '', true]);
  // 2) recusada dentro de um período ainda não pago: continua no período e o pagamento espera a nova análise
  const d2 = (await c.post('/api/despesas', { data: dia(1), categoria: 'Hotel', valor: 100 })).dados;
  await a.post(`/api/admin/despesas/${d1.id}/aprovar`);
  const per = (await c.post('/api/periodos/fechar')).dados.periodo;
  await a.post(`/api/admin/despesas/${d2.id}/recusar`);
  const r2 = await c.put(`/api/despesas/${d2.id}/reenviar`, { data: dia(5), categoria: 'Hotel', valor: 90 });
  assert.equal(r2.status, 200, JSON.stringify(r2.dados));
  const dados = (await a.get('/api/admin/dados')).dados;
  assert.equal(dados.despesas.find(x => x.id === d2.id).periodoId, per.id, 'continua no mesmo período');
  assert.equal(dados.periodos.find(p => p.id === per.id).dataInicial, dia(5), 'datas do período incluem a data corrigida');
  assert.equal((await a.post(`/api/admin/periodos/${per.id}/pagar`)).status, 400, 'pagamento espera a nova análise');
  await a.post(`/api/admin/despesas/${d2.id}/aprovar`);
  assert.equal((await a.post(`/api/admin/periodos/${per.id}/pagar`)).dados.periodo.valorPago, 135.5);
  // 3) período já pago: recusada não muda mais
  await a.post(`/api/admin/periodos/${per.id}/desfazer-pagamento`);
  await a.post(`/api/admin/despesas/${d2.id}/reabrir`); await a.post(`/api/admin/despesas/${d2.id}/recusar`);
  await a.post(`/api/admin/periodos/${per.id}/pagar`);
  assert.equal((await c.put(`/api/despesas/${d2.id}/reenviar`, { data: dia(5), categoria: 'Hotel', valor: 90 })).status, 400);
  assert.equal((await c.del(`/api/despesas/${d2.id}`)).status, 400);
  // 4) excluir a recusada de um período aberto; período que fica vazio sai junto
  const d3 = (await c.post('/api/despesas', { data: dia(1), categoria: 'Hotel', valor: 20 })).dados;
  const per2 = (await c.post('/api/periodos/fechar')).dados.periodo;
  await a.post(`/api/admin/despesas/${d3.id}/recusar`);
  assert.equal((await c.del(`/api/despesas/${d3.id}`)).status, 200);
  const depois = (await a.get('/api/admin/dados')).dados;
  assert.ok(!depois.despesas.some(x => x.id === d3.id) && !depois.periodos.some(p => p.id === per2.id));
});

test('colaborador desativado perde o acesso na hora', async () => {
  const a = await adminLogado();
  const { c, id } = await novoColaborador(a);
  await a.put('/api/admin/colaboradores/' + id, { ativo: false });
  assert.equal((await c.get('/api/me')).status, 401);
});

test('prestação: comprovantes (anexar, ver, remover, limite) e data com ano inválido', async () => {
  const a = await adminLogado();
  const { id: colaboradorId } = await novoColaborador(a);
  const base = { colaboradorId, dataInicial: ontem(), dataFinal: ontem(), mesRef: ontem().slice(0, 7), hotel: 100 };
  // ano absurdo (ex.: 07/07/7777) é recusado
  assert.equal((await a.post('/api/admin/prestacoes', { ...base, dataInicial: '7777-07-07', dataFinal: '7777-07-07', mesRef: '7777-07' })).status, 400);

  const p = (await a.post('/api/admin/prestacoes', base)).dados;
  assert.equal(p.fotos, 0);
  assert.equal((await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: fotoFake() })).dados.fotos, 1);
  assert.equal((await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: fotoFake() })).dados.fotos, 2);
  assert.equal((await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: 'data:image/png;base64,AAAA' })).status, 400);

  const f = await a.get(`/api/admin/prestacoes/${p.id}/fotos/1`);
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'image/jpeg');
  assert.equal((await a.get(`/api/admin/prestacoes/${p.id}/fotos/5`)).status, 404);
  assert.equal((await cliente().get(`/api/admin/prestacoes/${p.id}/fotos/0`)).status, 401);

  // editar a prestação não perde as fotos
  assert.equal((await a.put('/api/admin/prestacoes/' + p.id, { ...base, hotel: 150 })).dados.fotos, 2);
  // remover uma
  assert.equal((await a.del(`/api/admin/prestacoes/${p.id}/fotos/0`)).dados.fotos, 1);
  // limite de 10
  for (let i = 0; i < 9; i++) await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: fotoFake() });
  assert.equal((await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: fotoFake() })).status, 400);
  // excluir a prestação
  assert.equal((await a.del('/api/admin/prestacoes/' + p.id)).status, 200);
  assert.equal((await a.get(`/api/admin/prestacoes/${p.id}/fotos/0`)).status, 404);
});

test('prestação: editar mantém nome e função da época; mês fora do período e colaborador desativado são recusados', async () => {
  const a = await adminLogado();
  const { id: colaboradorId } = await novoColaborador(a, 'Vendedor');
  const base = { colaboradorId, dataInicial: '2026-03-02', dataFinal: '2026-03-05', mesRef: '2026-03', hotel: 100 };
  const p = (await a.post('/api/admin/prestacoes', base)).dados;
  // o colaborador muda de nome e de função depois
  await a.put('/api/admin/colaboradores/' + colaboradorId, { nome: 'Nome Novo', usuario: 'nomenovo' + Date.now().toString(36), funcao: 'Promotora' });
  const editada = (await a.put('/api/admin/prestacoes/' + p.id, { ...base, hotel: 120 })).dados;
  assert.equal(editada.hotel, 120);
  assert.equal(editada.funcao, 'Vendedor', 'a função da época continua');
  assert.equal(editada.colaborador, p.colaborador, 'o nome da época continua');
  // mês de referência fora do período
  assert.equal((await a.post('/api/admin/prestacoes', { ...base, mesRef: '2026-11' })).status, 400);
  // colaborador desativado: não aceita prestação nova, mas a antiga continua editável
  await a.put('/api/admin/colaboradores/' + colaboradorId, { ativo: false });
  assert.equal((await a.post('/api/admin/prestacoes', base)).status, 400);
  assert.equal((await a.put('/api/admin/prestacoes/' + p.id, { ...base, hotel: 130 })).status, 200);
});

test('paraNumero: milhar com ponto vindo da planilha formatada', () => {
  assert.equal(paraNumero('1.234'), 1234);
  assert.equal(paraNumero('12.345.678'), 12345678);
  assert.equal(paraNumero('12.5'), 12.5);
});

test('datas que não existem (31/02, 30/04, 29/02 fora de ano bissexto) são recusadas', async () => {
  const a = await adminLogado();
  const { c, id: colaboradorId } = await novoColaborador(a);
  for (const data of ['2026-02-31', '2026-04-31', '2025-02-29']) {
    const r = await c.post('/api/despesas', { data, categoria: 'Hotel', valor: 10 });
    assert.equal(r.status, 400, data);
    assert.match(r.dados.erro, /não existe/);
  }
  const base = { colaboradorId, dataInicial: '2026-02-30', dataFinal: '2026-03-02', mesRef: '2026-02', hotel: 10 };
  assert.equal((await a.post('/api/admin/prestacoes', base)).status, 400);
  // 29/02 em ano bissexto existe
  assert.equal((await a.post('/api/admin/prestacoes', { ...base, dataInicial: '2024-02-29', dataFinal: '2024-03-02', mesRef: '2024-02' })).status, 201);
});

test('log de erro: resumo de um erro do Google não mostra o token de acesso', async () => {
  const { resumoErro, ondeAconteceu } = require('../services/erros');
  const http = require('node:http');
  const { default: ky } = await import('ky');
  // Servidor falso que responde como a API do Google quando falta permissão
  const falso = http.createServer((req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 403, message: 'The caller does not have permission' } }));
  });
  await new Promise(ok => falso.listen(0, ok));
  const TOKEN = 'ya29.TOKEN_DE_TESTE_123';
  let err;
  try {
    // Mesmo jeito que a biblioteca da planilha põe o token: cabeçalho Authorization num hook
    await ky.get(`http://127.0.0.1:${falso.address().port}/planilha`, {
      retry: 0,
      hooks: { beforeRequest: [({ request }) => { request.headers.set('Authorization', `Bearer ${TOKEN}`); }] },
    });
  } catch (e) { err = e; } finally { falso.close(); }
  assert.ok(err, 'a requisição deveria falhar');
  assert.ok(require('node:util').inspect(err).includes(TOKEN), 'o objeto inteiro do erro contém o token (motivo do resumo)');
  const linha = resumoErro(err);
  assert.ok(!linha.includes(TOKEN), linha);
  assert.ok(!ondeAconteceu(err).includes(TOKEN));
  assert.match(linha, /403/);
  // Erro comum de código: mostra a mensagem e onde aconteceu
  const comum = new TypeError('x is not a function');
  assert.equal(resumoErro(comum), 'TypeError: x is not a function');
  assert.match(ondeAconteceu(comum), /at /);
});

test('aprovação: decisão já tomada em outra aba não é trocada sem aviso (409)', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const d = (await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 10 })).dados;
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/reabrir`)).status, 409); // já está em análise
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/aprovar`)).status, 200);
  const r = await a.post(`/api/admin/despesas/${d.id}/recusar`); // aba antiga ainda mostrava "Em análise"
  assert.equal(r.status, 409);
  assert.match(r.dados.erro, /outra tela/);
  assert.equal((await a.get('/api/admin/dados')).dados.despesas.find(x => x.id === d.id).status, 'Aprovada');
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/reabrir`)).status, 200);
  assert.equal((await a.post(`/api/admin/despesas/${d.id}/recusar`)).status, 200);
});

test('login: trocar de IP a cada tentativa não escapa do bloqueio da conta', async () => {
  const a = await adminLogado();
  const { usuario, senha } = await novoColaborador(a);
  const tentar = (ip, s) => fetch(B + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ usuario, senha: s }),
  }).then(r => r.status);
  // 4 erros por IP (abaixo do limite de 5 por aparelho), em IPs diferentes
  const status = [];
  for (let i = 0; i < 24; i++) status.push(await tentar(`10.9.${Math.floor(i / 4)}.1`, 'errada'));
  assert.ok(status.slice(0, 20).every(s => s === 401), status.join(','));
  assert.ok(status.slice(20).every(s => s === 429), status.join(','));
  // Bloqueada a conta, nem a senha certa entra por um IP novo
  assert.equal(await tentar('10.9.99.1', senha), 429);
});

test('foto trocada muda a versão (fotoV) para o painel não mostrar a antiga do cache', async () => {
  const a = await adminLogado();
  const { c } = await novoColaborador(a);
  const d = (await c.post('/api/despesas', { data: ontem(), categoria: 'Hotel', valor: 10, foto: fotoFake() })).dados;
  assert.match(d.fotoV, /^[0-9a-f]{10}$/);
  const outra = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]).toString('base64');
  assert.equal((await c.put(`/api/despesas/${d.id}/foto`, { foto: outra })).status, 200);
  const noPainel = (await a.get('/api/admin/dados')).dados.despesas.find(x => x.id === d.id);
  assert.ok(noPainel.fotoV && noPainel.fotoV !== d.fotoV, 'a versão deveria mudar');
  assert.ok(!JSON.stringify(noPainel).includes('ajuda-de-custo/'), 'a referência da foto não sai do servidor');
  const img = await a.get(`/api/admin/despesas/${d.id}/foto?v=${noPainel.fotoV}`);
  assert.equal(img.status, 200);
  assert.equal(img.dados[img.dados.length - 1], 9); // é a foto nova
});

test('comprovante: remover pela versão; aba desatualizada não apaga a foto errada (409)', async () => {
  const a = await adminLogado();
  const { id: colaboradorId } = await novoColaborador(a);
  const p = (await a.post('/api/admin/prestacoes', { colaboradorId, dataInicial: ontem(), dataFinal: ontem(), mesRef: ontem().slice(0, 7), hotel: 10 })).dados;
  const foto = n => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, n)]).toString('base64');
  let r;
  for (const n of [1, 2, 3]) r = await a.post(`/api/admin/prestacoes/${p.id}/fotos`, { foto: foto(n) });
  const [vVerm, vAzul, vVerde] = r.dados.fotosV;
  assert.equal(r.dados.fotosV.length, 3);
  // aba B remove a 1ª (vermelha)
  r = await a.del(`/api/admin/prestacoes/${p.id}/fotos/0?v=${vVerm}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.dados.fotosV, [vAzul, vVerde]);
  // aba A (desatualizada) tenta remover a azul pela posição antiga 1: remove a azul, não a verde
  r = await a.del(`/api/admin/prestacoes/${p.id}/fotos/1?v=${vAzul}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.dados.fotosV, [vVerde]);
  // tentar remover de novo a vermelha (já removida) → conflito
  assert.equal((await a.del(`/api/admin/prestacoes/${p.id}/fotos/0?v=${vVerm}`)).status, 409);
  // abrir pela versão entrega a foto certa
  const img = await a.get(`/api/admin/prestacoes/${p.id}/fotos/0?v=${vVerde}`);
  assert.equal(img.status, 200);
  assert.equal(img.dados[img.dados.length - 1], 3);
});
