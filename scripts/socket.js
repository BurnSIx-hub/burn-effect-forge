/**
 * 🔥 Кузня эффектов — поручения Мастеру.
 *
 * Игрок может «Снять проклятие» с союзника, а менять чужого персонажа ему
 * нельзя. Такие действия уходят активному Мастеру по сокету модуля.
 */

import { MODULE_ID } from "./constants.js";
import { dispel } from "./applier.js";

const CHANNEL = `module.${MODULE_ID}`;
const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

const handlers = {
  /** Заклинание сработало по целям — снять то, что им снимается */
  async dispel({ actorUuids = [], keys = [], by = "" }) {
    const lines = [];
    for (const uuid of actorUuids) {
      const doc = await fromUuid(uuid);
      const actor = doc?.actor ?? doc;
      if (!(actor instanceof Actor)) continue;
      const removed = await dispel(actor, keys);
      if (removed.length) lines.push(fmt("BEF.Chat.Dispelled", { actor: actor.name, effects: removed.join(", ") }));
    }
    if (!lines.length) return;
    ChatMessage.create({
      content: `<p><strong>${foundry.utils.escapeHTML(by)}</strong></p><ul>${lines.map((l) => `<li>${foundry.utils.escapeHTML(l)}</li>`).join("")}</ul>`,
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
      speaker: { alias: loc("BEF.Title") }
    });
  }
};

export function registerSocket() {
  game.socket.on(CHANNEL, (msg) => {
    if (!game.user.isActiveGM) return;
    handlers[msg?.action]?.(msg.payload ?? {});
  });
}

/** Выполнить у Мастера: сам Мастер — сразу, игрок — через сокет */
export async function requestGM(action, payload) {
  if (game.user.isActiveGM) return handlers[action]?.(payload);
  if (!game.users.activeGM) return; // Мастера нет — снимать некому
  game.socket.emit(CHANNEL, { action, payload });
}
