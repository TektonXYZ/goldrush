// What the game last heard from GET /api/race: the board, the server-clock offset and this player's horse. The
// Saloon projector and the Races app both show it through the GoldRush Downs broadcast (src/race/view.ts).
import type { RaceBoard } from "../../shared/race";

export const raceFeed: { board: RaceBoard | null; offset: number; myHorse: number | null; bets?: Array<{ race: number; horse: number }> } = { board: null, offset: 0, myHorse: null };
