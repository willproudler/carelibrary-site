import test from 'node:test';
import assert from 'node:assert/strict';
import {fullAppOrigin, fullAppAddress} from '../native/full-app-entry.mjs';

test('assigned readers open native book, source, Compare and axiom addresses', async () => {
  const origin = await fullAppOrigin({authenticated:true, full_app_origin:'https://reader.example.org'}, 'https://site.example.org');
  for (const hash of ['#book=hume&source=R1', '#view=compare&book=kant', '#view=compare&book=kant&readings=models', '#book=hume&unit=U1&ref=A1']) {
    const target = new URL(fullAppAddress(origin, {hash,search:''}));
    assert.equal(target.origin, origin);
    assert.equal(target.pathname, '/__care_open');
    assert.equal(target.search.slice(1), hash.slice(1));
  }
});
test('existing website manuscripts, companions and field addresses keep their state', () => {
  for (const [hash, search] of [['#view=studio&draft=private',''], ['#field=F&scope=a',''], ['', '?care_studio_embed=1']])
    assert.equal(fullAppAddress('https://reader.example.org',{hash,search}), '');
});
test('both review links require the exact launched workspace revision', async () => {
  const revision = 'a'.repeat(64);
  for (const port of [8881, 8884]) {
    const site = 'http://127.0.0.1:' + port;
    const fetcher = async url => url === site + '/native/local-preview-workspace.json'
      ? Response.json({port:8886, revision}) : new Response('care-web-preview/' + revision);
    assert.equal(await fullAppOrigin({local_preview:true}, site, fetcher), 'http://127.0.0.1:8886');
    const stale = async url => url.endsWith('.json') ? fetcher(url) : new Response('care-web-preview/' + 'b'.repeat(64));
    await assert.rejects(fullAppOrigin({local_preview:true}, site, stale), /current CARE workspace/);
  }
  assert.equal(await fullAppOrigin({}, 'https://site.example.org', () => {throw Error('unexpected probe');}), '');
  const target = fullAppAddress('http://127.0.0.1:8886', {hash:'#view=numogram&demon=MESH-14',search:''});
  assert.equal(new URL(target).searchParams.get('demon'), 'MESH-14');
});
