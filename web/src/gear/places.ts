/** The panel loads without three.js, so what it needs to know about places is here. */
export const PLACES = {
  hand_r: { name: "Right hand", words: ["Sword", "Axe", "Spear", "Staff", "Lantern"] },
  hand_l: { name: "Left hand", words: ["Lantern", "Torch", "Dagger", "Bow", "Sword"] },
  arm_l: { name: "Left arm", words: ["Shield"] },
  arm_r: { name: "Right arm", words: ["Shield"] },
  head: { name: "Head", words: ["Helmet", "Hat", "Hood", "Crown"] },
  back: { name: "Back", words: ["Backpack", "Quiver", "Shield", "Sword"] },
  hip_l: { name: "Left hip", words: ["Pouch", "Keys", "Lantern", "Dagger"] },
  hip_r: { name: "Right hip", words: ["Pouch", "Keys", "Lantern", "Dagger"] },
  mouth: { name: "Mouth", words: ["Sword", "Bone", "Lantern", "Axe"] },
  neck: { name: "Neck", words: ["Lantern", "Bell", "Keys"] },
  side_l: { name: "Left side", words: ["Bag", "Pouch", "Quiver", "Shield"] },
  side_r: { name: "Right side", words: ["Bag", "Pouch", "Quiver", "Shield"] },
};
export type Place = keyof typeof PLACES;

/** How someone moved an item from where it was put: along its handle in centimeters, around it, and its size in percent. */
export type Adjust = { slide: number; turn: number; size: number; flip: boolean };
export const UNTOUCHED: Adjust = { slide: 0, turn: 0, size: 100, flip: false };
