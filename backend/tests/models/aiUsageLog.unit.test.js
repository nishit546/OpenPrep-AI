import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const { AIUsageLog } = require('../../models');

describe('AIUsageLog model schema', () => {
  it('declares explicit composite indexes instead of inline attribute indexes', () => {
    expect(AIUsageLog.rawAttributes.userId.index).toBeUndefined();
    expect(AIUsageLog.rawAttributes.feature.index).toBeUndefined();
    expect(AIUsageLog.options.indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['userId', 'createdAt'] }),
        expect.objectContaining({ fields: ['feature', 'createdAt'] }),
        expect.objectContaining({ fields: ['status', 'createdAt'] }),
      ])
    );
  });

  it('enforces UUID validation on the primary key', () => {
    const validators = AIUsageLog.rawAttributes.id.validate;
    expect(validators).toBeDefined();
    expect(validators.isUUID).toBeTruthy();
  });

  it('does not fall back to a differently-cased AIUsageLog lookup in the rate limiter', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', 'middleware', 'aiRateLimiter.js'),
      'utf8'
    );
    expect(source).not.toMatch(/db\.AiUsageLog/);
    expect(source).toMatch(/db\.AIUsageLog/);
  });
});
