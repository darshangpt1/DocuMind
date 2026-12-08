import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
const credentials = new SharedArray('credentials', () =>
  JSON.parse(open('/reports/k6-credentials.json'))
);
export const options = {
  vus: Number(__ENV.K6_VUS || 10),
  duration: __ENV.K6_DURATION || '15s',
  summaryTrendStats: ['avg', 'min', 'med', 'p(50)', 'p(95)', 'p(99)', 'max'],
  thresholds: { http_req_failed: ['rate<0.01'], checks: ['rate>0.99'] },
};
export default function () {
  const r = http.post(
    `${__ENV.API_URL || 'http://api:3000'}/api/search`,
    JSON.stringify({ query: 'zirconium valve', method: 'hybrid', cache: false }),
    {
      headers: {
        Authorization: `Bearer ${credentials[0].token}`,
        'Content-Type': 'application/json',
      },
    }
  );
  check(r, {
    'HTTP 200 and nonempty results': (x) => x.status === 200 && x.json('results').length > 0,
  });
}
export function handleSummary(data) {
  return {
    '/reports/k6.json': JSON.stringify(data, null, 2),
    '/reports/k6.md': `# k6 mock-provider search\n\n${JSON.stringify(data.metrics, null, 2)}\n`,
  };
}
