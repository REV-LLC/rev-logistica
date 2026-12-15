import { UppercaseBodyMiddleware } from './uppercase-body.middleware';

it('preserves cryptographic fingerprints globally while normalizing business text', () => {
  const fingerprint = 'a0123456789bcdef'.repeat(4);
  const request = {
    body: {
      fingerprint,
      reason: 'Corrección de obra',
      requestId: 'f8b5b001-3249-4a65-8a99-7182b8af4171',
      nested: [{ fingerprint }],
    },
  };
  const next = jest.fn();
  new UppercaseBodyMiddleware().use(request as never, {} as never, next);
  expect(request.body.fingerprint).toBe(fingerprint);
  expect(request.body.nested[0].fingerprint).toBe(fingerprint);
  expect(request.body.reason).toBe('CORRECCIÓN DE OBRA');
  expect(request.body.requestId).toBe('f8b5b001-3249-4a65-8a99-7182b8af4171');
  expect(next).toHaveBeenCalledTimes(1);
});
