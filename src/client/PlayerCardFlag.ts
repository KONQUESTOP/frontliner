// The player card (the <player-card> strip, its Store items, the Inventory's
// Player card tab, the end screen's card and "Get their look" rows, the card
// backdrops behind names) is held back for now. Every surface that shows it
// checks this one flag, so turning the feature back on is a one-line change:
// set it to true. The implementation, schemas and en.json keys all stay.
export const PLAYER_CARD_ENABLED: boolean = false;
