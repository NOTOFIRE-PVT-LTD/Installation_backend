const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTenderItemsWithAi,
  buildGeminiModelList,
  trimPdfText,
} = require('./tenderItemsAi.service');

const ORIGINAL_FETCH = global.fetch;
const ORIGINAL_GEMINI_KEY = process.env.GEMINI_API_KEY;
const ORIGINAL_OPENAI_KEY = process.env.OPENAI_API_KEY;

afterEach(() => {
  global.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_GEMINI_KEY === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  if (ORIGINAL_OPENAI_KEY === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_OPENAI_KEY;
});

describe('tenderItemsAi.service', () => {
  it('prioritizes fast flash-lite models ahead of slow configured gemini-3.6-flash', () => {
    const models = buildGeminiModelList('gemini-3.6-flash');
    assert.equal(models[0], 'gemini-3.5-flash-lite');
    assert.equal(models[1], 'gemini-flash-lite-latest');
    assert.ok(models.indexOf('gemini-3.6-flash') > models.indexOf('gemini-3.1-flash-lite'));
  });

  it('keeps an explicit non-slow configured model first', () => {
    const models = buildGeminiModelList('models/gemini-4-flash');
    assert.equal(models[0], 'gemini-4-flash');
    assert.equal(models[1], 'gemini-3.5-flash-lite');
  });

  it('aborts a hanging model attempt and falls back to the next model', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;

    const calledModels = [];
    global.fetch = (url, init) => {
      const m = String(url).match(/models\/([^:]+):generateContent/);
      calledModels.push(m?.[1]);
      if (calledModels.length === 1) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [{ itemName: 'Supply of Monitor Module', quantity: 10, amount: 50000 }],
                      amountUnit: '',
                      notes: '',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      });
    };

    const res = await parseTenderItemsWithAi('Monitor Module | 10 | 50000', {
      perAttemptTimeoutMs: 120,
      totalBudgetMs: 3000,
    });
    assert.equal(calledModels.length, 2);
    assert.equal(res.items[0].itemName, 'Monitor Module');
    assert.equal(res.items[0].quantity, 10);
    assert.equal(res.items[0].amount, 50000);
  });

  it('fails immediately on 401/403 without retrying all models', async () => {
    process.env.GEMINI_API_KEY = 'bad-key';
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: { message: 'API key invalid' } }),
      };
    };

    await assert.rejects(
      () => parseTenderItemsWithAi('Item | Qty | Amount'),
      (err) => err.statusCode === 502 && /API key invalid/.test(err.message)
    );
    assert.equal(calls, 1);
  });

  it('returns 504 ApiError when attempts time out past budget', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    global.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    await assert.rejects(
      () =>
        parseTenderItemsWithAi('Item | Qty | Amount', {
          perAttemptTimeoutMs: 120,
          totalBudgetMs: 250,
        }),
      (err) => err.statusCode === 504 && /timed out/i.test(err.message)
    );
  });

  it('preserves item table pages when trimming huge multi-page PDF text', () => {
    const cover = '--- Page 1 ---\nLETTER OF ACCEPTANCE | LOA No: ECR/101';
    const fillerPages = Array.from({ length: 40 }, (_, i) =>
      `--- Page ${i + 2} ---\n${'General conditions of contract clause text without tables. '.repeat(80)}`
    ).join('\n\n');
    const itemsPage =
      '--- Page 42 ---\nSl No | Item Description | Item Qty | Bid Amount\n1 | CO2 - 6.5 Kg | 25 | 125000';
    const huge = `${cover}\n\n${fillerPages}\n\n${itemsPage}`;
    assert.ok(huge.length > 120_000);

    const trimmed = trimPdfText(huge);
    assert.ok(trimmed.length <= 120_200);
    assert.ok(trimmed.includes('CO2 - 6.5 Kg'));
    assert.ok(trimmed.includes('LETTER OF ACCEPTANCE'));
  });

  it('extracts items from scanned PDF page images via Gemini inlineData', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;

    let sentBody = null;
    global.fetch = async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [{ itemName: 'Supply of Multi Sensor Detector', quantity: 40, amount: 180000 }],
                      amountUnit: '',
                      notes: 'Read from scanned page',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const res = await parseTenderItemsWithAi({
      text: '',
      images: ['data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD='],
    });
    assert.equal(res.usedOcr, true);
    assert.equal(res.provider, 'gemini');
    assert.equal(res.items[0].itemName, 'Multi Sensor Detector');
    assert.equal(res.items[0].quantity, 40);
    const parts = sentBody.contents[0].parts;
    assert.equal(parts.length, 2);
    assert.equal(parts[1].inlineData.mimeType, 'image/jpeg');
    assert.equal(parts[1].inlineData.data, '/9j/4AAQSkZJRgABAQAAAQABAAD=');
  });

  it('extracts items from scanned PDF page images via OpenAI vision fallback', async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.OPENAI_API_KEY = 'test-openai-key';

    let sentBody = null;
    global.fetch = async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [{ itemName: 'Hooter', quantity: 12, amount: 36000 }],
                  amountUnit: '',
                  notes: '',
                }),
              },
            },
          ],
        }),
      };
    };

    const res = await parseTenderItemsWithAi({
      text: '--- Page 1 ---\nCover Page',
      images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'],
    });
    assert.equal(res.usedOcr, true);
    assert.equal(res.provider, 'openai');
    assert.equal(res.items[0].itemName, 'Hooter');
    const userContent = sentBody.messages[1].content;
    assert.equal(Array.isArray(userContent), true);
    assert.equal(userContent[1].type, 'image_url');
    assert.equal(
      userContent[1].image_url.url,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    );
  });

  it('rejects requests with neither PDF text nor scanned images', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    await assert.rejects(
      () => parseTenderItemsWithAi({ text: '   ', images: [] }),
      (err) => err.statusCode === 400
    );
  });

  it('rejects more than 12 scanned PDF page images', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const images = Array.from({ length: 13 }, () => 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    await assert.rejects(
      () => parseTenderItemsWithAi({ text: '', images }),
      (err) => err.statusCode === 400 && /max 12/i.test(err.message)
    );
  });
});
