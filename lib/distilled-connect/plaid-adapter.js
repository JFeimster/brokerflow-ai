import plaid from 'plaid/legacy';
import { sandboxConfig } from './config.js';
const { Configuration, PlaidApi, PlaidEnvironments } = plaid;

// Only instantiated after the explicit sandbox gates; no caller-supplied URL.
export function createPlaidSandboxAdapter(env = process.env) {
  const config = sandboxConfig(env);
  const client = new PlaidApi(new Configuration({ basePath: PlaidEnvironments.sandbox,
    baseOptions: { headers: { 'PLAID-CLIENT-ID': config.clientId, 'PLAID-SECRET': config.secret } } }));
  return {
    async createSandboxFixture({ startDate, endDate }) {
      const result = await client.sandboxPublicTokenCreate({ institution_id: 'ins_109508', initial_products: ['statements'],
        options: { statements: { start_date: startDate, end_date: endDate } } });
      return result.data.public_token;
    },
    async removeSandboxItem(accessToken) { await client.itemRemove({ access_token: accessToken }); },
    async createLinkToken({ subjectId, startDate, endDate }) {
      const result = await client.linkTokenCreate({ user: { client_user_id: subjectId }, client_name: 'Distilled Connect Sandbox',
        products: ['statements'], country_codes: ['US'], language: 'en', statements: { start_date: startDate, end_date: endDate } });
      return result.data.link_token;
    },
    async createUpdateToken({ subjectId, accessToken }) {
      const result = await client.linkTokenCreate({ user: { client_user_id: subjectId }, client_name: 'Distilled Connect Sandbox',
        access_token: accessToken, country_codes: ['US'], language: 'en' });
      return result.data.link_token;
    },
    async exchange(publicToken) {
      const result = await client.itemPublicTokenExchange({ public_token: publicToken });
      return { accessToken: result.data.access_token, itemId: result.data.item_id };
    },
    async listStatements(accessToken) { return (await client.statementsList({ access_token: accessToken })).data.accounts; },
    async downloadStatement(accessToken, statementId) {
      const result = await client.statementsDownload({ access_token: accessToken, statement_id: statementId }, { responseType: 'arraybuffer' });
      return { bytes: Buffer.from(result.data), hash: result.headers['plaid-content-hash'] };
    },
  };
}
