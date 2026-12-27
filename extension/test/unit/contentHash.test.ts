import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { contentHash, splitLines } from '../../src/adapters/contentHash';

describe('POMP content hash', () => {
  it('matches UTF-8 SHA-256 for CRLF, CR, astral code points and Korean', () => {
    const expected = createHash('sha256').update('한글\n\u{1f600}\nx\n').digest('hex');
    assert.equal(contentHash('한글\r\n\u{1f600}\rx\n'), expected);
    assert.equal(contentHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
  it('encodes unpaired UTF-16 units losslessly before and after a valid pair', () => {
    const bytes = Buffer.from('eda080f09f9880edbfbf0aeda080', 'hex');
    assert.equal(contentHash('\ud800\ud83d\ude00\udfff\r\ud800'), createHash('sha256').update(bytes).digest('hex'));
    assert.notEqual(contentHash('\ud800'), contentHash('\ufffd'));
    assert.notEqual(contentHash('\udfff'), contentHash('\ud800'));
  });
  it('recognizes logical Unicode breaks without normalizing them for hashing', () => {
    assert.deepEqual(splitLines(''), []);
    assert.deepEqual(splitLines('\r\n\r\n'), ['', '']);
    assert.deepEqual(splitLines('a\rb\r\nc\nd\u0085e\u2028f\u2029'), ['a','b','c','d','e','f']);
    assert.notEqual(contentHash('a\u2028b'), contentHash('a\nb'));
  });
});
