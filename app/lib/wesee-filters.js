// Filter fields the Wesee products endpoint accepts. Shared by the server and the browser,
// so keep this file free of server-only imports.
export const FILTERS = ["material", "shape", "frame_type", "genders", "color"];

// Allowed values from the Wesee API documentation. Values are sent exactly as listed,
// including "Titaium", which is how the API spells it.
export const FILTER_OPTIONS = {
  material: ["Acetate", "Metal", "Plastic", "Titaium", "Tr90", "Mixed Materials"],
  shape: ["Aviator", "Browline", "Cateye", "Geometric", "Oval", "Rectangle", "Round", "Square"],
  frame_type: ["Full Rim", "Rimless", "Semi Rimless"],
  genders: ["Men", "Women"],
  color: [
    "Black",
    "Black Crystal",
    "Blue",
    "Brown",
    "Crystal",
    "Floral",
    "Gray",
    "Green",
    "Gold",
    "Pink",
    "Red",
    "Silver",
    "Tortoise",
    "White",
    "Amber",
    "Azure Green",
    "Dark Green",
    "Light Blue",
    "Marble Color",
    "Multicolor",
    "Orange",
    "Purple",
    "Yellow",
    "Champagne",
  ],
};
