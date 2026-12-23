/**
 * Does one JSON Schema fit another?
 *
 * `fits(producer, consumer)` asks whether every value the producer may give is
 * one the consumer accepts. For a response the server produces and the app
 * consumes; for a request it is the other way round. So one rule covers both:
 *
 * - a field the consumer requires, the producer must always give;
 * - a type, null, or enum value the producer may give, the consumer must take;
 * - a field on the app's side must exist on the server's side. In a response
 *   that is a field the app reads and the server never sends; in a request it
 *   is a field the app sends and the server ignores, which is how a rename
 *   slips through when unknown fields are stripped.
 *
 * Formats, patterns and lengths are not compared. They say what a good value
 * looks like, not what shape it has, and the shape is what breaks a client.
 *
 * Covers the JSON Schema that zod and joi-to-json produce: type (or a list of
 * types), properties, required, items, enum, anyOf/oneOf, and an empty schema
 * meaning "anything".
 */

const UNION = ['anyOf', 'oneOf'];

/** A schema as a list of single-type variants. `null` stands for "anything". */
function variants(schema) {
  if (!schema || typeof schema !== 'object') return [null];
  for (const key of UNION) {
    if (Array.isArray(schema[key])) {
      const { [key]: branches, ...rest } = schema;
      return branches.flatMap((branch) => variants({ ...rest, ...branch }));
    }
  }
  if (Array.isArray(schema.type)) {
    return schema.type.flatMap((type) => variants({ ...schema, type }));
  }
  if (schema.type === undefined) {
    if (schema.properties) return [{ ...schema, type: 'object' }];
    if (schema.items) return [{ ...schema, type: 'array' }];
    if (Array.isArray(schema.enum)) return [schema];
    return [null];
  }
  return [schema];
}

/** Can a value of type `p` be read as type `c`? An integer is a number. */
function typeFits(p, c) {
  return p === c || (p === 'integer' && c === 'number');
}

function describe(variant) {
  if (variant === null) return 'anything';
  if (Array.isArray(variant.enum) && variant.type === undefined) return `one of ${variant.enum.join(', ')}`;
  return variant.type;
}

/**
 * @param {object} producer  JSON Schema of what one side gives
 * @param {object} consumer  JSON Schema of what the other side accepts
 * @param {object} options
 * @param {'producer'|'consumer'} options.app  which of the two is the app
 * @returns {string[]} problems, each naming the field it is about; empty means it fits
 */
function fits(producer, consumer, { app }, at = '') {
  const here = at || '(the whole body)';
  const consumerVariants = variants(consumer);
  if (consumerVariants.includes(null)) return [];

  const problems = [];
  for (const p of variants(producer)) {
    if (p === null) {
      problems.push(`${here}: one side allows anything, the other expects ${consumerVariants.map(describe).join(' or ')}`);
      continue;
    }
    const candidates = consumerVariants.filter((c) =>
      p.type === undefined || c.type === undefined ? true : typeFits(p.type, c.type),
    );
    if (candidates.length === 0) {
      problems.push(`${here}: ${describe(p)} where ${consumerVariants.map(describe).join(' or ')} is expected`);
      continue;
    }
    // Any one matching branch will do; report the first branch's problems if none does.
    const tries = candidates.map((c) => fitsVariant(p, c, { app }, at));
    if (!tries.some((found) => found.length === 0)) problems.push(...tries[0]);
  }
  return problems;
}

function fitsVariant(p, c, options, at) {
  const here = at || '(the whole body)';
  const problems = [];

  if (Array.isArray(c.enum)) {
    if (!Array.isArray(p.enum)) {
      problems.push(`${here}: any ${p.type} where only ${c.enum.join(', ')} is accepted`);
    } else {
      const extra = p.enum.filter((value) => !c.enum.includes(value));
      if (extra.length) problems.push(`${here}: ${extra.join(', ')} is not accepted (only ${c.enum.join(', ')})`);
    }
  }

  if (p.type === 'array') {
    problems.push(...fits(p.items, c.items, options, `${at}[]`));
  }

  if (p.type === 'object') {
    const pProps = p.properties || {};
    const cProps = c.properties || {};
    const pRequired = new Set(p.required || []);
    const field = (key) => (at ? `${at}.${key}` : key);

    for (const key of c.required || []) {
      if (!(key in pProps)) {
        // In a response, a field the app needs and the server lacks is
        // reported below with every other field the server lacks.
        if (options.app === 'producer') problems.push(`${field(key)}: the server requires it, the app never sends it`);
        continue;
      }
      if (!pRequired.has(key)) problems.push(`${field(key)}: required, but may be left out`);
    }

    // Fields on the app's side must exist on the server's side.
    const appProps = options.app === 'consumer' ? cProps : pProps;
    const serverProps = options.app === 'consumer' ? pProps : cProps;
    for (const key of Object.keys(appProps)) {
      if (key in serverProps) continue;
      problems.push(
        options.app === 'consumer'
          ? `${field(key)}: the app reads it, the server never sends it`
          : `${field(key)}: the app sends it, the server does not accept it`,
      );
    }

    for (const key of Object.keys(pProps)) {
      if (key in cProps) problems.push(...fits(pProps[key], cProps[key], options, field(key)));
    }
  }

  return problems;
}

module.exports = { fits, variants };
