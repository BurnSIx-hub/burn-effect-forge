/**
 * 🔥 Кузня эффектов — помощники поведения региона без обращений к Foundry
 * (их проверяет самопроверка под node).
 */

/**
 * Токены сцены внутри региона, которым Foundry не пришлёт вход: их ещё нет
 * в region.tokens.
 */
export function tokensMissingEnter(tokens, region) {
  const known = region?.tokens;
  const out = [];
  for (const token of tokens ?? []) {
    if (known?.has?.(token)) continue;
    let inside = false;
    try {
      inside = token.testInsideRegion(region);
    } catch {
      inside = false;
    }
    if (inside) out.push(token);
  }
  return out;
}

/** Задачи в работе: ключ → обещание */
const IN_FLIGHT = new Map();

/**
 * Одна задача на ключ за раз: пока она идёт, повторный вызов с тем же
 * ключом получает её же обещание, а не запускает вторую.
 */
export function singleFlight(key, task) {
  const running = IN_FLIGHT.get(key);
  if (running) return running;
  const job = Promise.resolve().then(task).finally(() => IN_FLIGHT.delete(key));
  IN_FLIGHT.set(key, job);
  return job;
}
