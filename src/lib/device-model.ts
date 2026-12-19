export function normalizeDeviceModelName(brandName: string, modelName: string) {
  const brand = brandName.trim().replace(/\s+/g, " ");
  const model = modelName.trim().replace(/\s+/g, " ");
  if (!brand || !model) return model;

  const matchesBrand = model.slice(0, brand.length).toLocaleLowerCase("fr") === brand.toLocaleLowerCase("fr");
  if (!matchesBrand) return model;

  const remainder = model.slice(brand.length);
  if (remainder && !/^[\s\-:]/u.test(remainder) && !/^\d/u.test(remainder)) return model;
  return remainder.replace(/^[\s\-:]+/u, "").trim().replace(/\s+/g, " ");
}

export function deviceModelNameKey(brandName: string, modelName: string) {
  return normalizeDeviceModelName(brandName, modelName)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatDeviceName(brandName: string, modelName: string) {
  const model = normalizeDeviceModelName(brandName, modelName);
  return model ? `${brandName.trim()} ${model}` : brandName.trim();
}
