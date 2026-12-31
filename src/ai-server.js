/**
 * Gets the AI's answers and explanations from the study server, which keeps
 * them for every model version (see server/). Zooniverse only has the galaxies.
 */

const get = (...args) => window.fetch(...args);

/** The model version for people outside the study. */
export async function fetchCurrentModel(serverUrl, fetchImpl = get) {
  const response = await fetchImpl(`${serverUrl}/models/current`, { credentials: 'omit' });
  if (!response.ok) throw new Error(`The study server answered ${response.status}.`);
  return (await response.json()).model;
}

/**
 * One version's answer for a galaxy, as the fields parsePrediction reads, or
 * null if that version has none. Throws if the server can't say.
 */
export async function fetchAnswer(serverUrl, model, galaxyId, heatMapKey, fetchImpl = get) {
  const folder = `${serverUrl}/models/${encodeURIComponent(model)}`;
  const response = await fetchImpl(`${folder}/${encodeURIComponent(galaxyId)}.json`, { credentials: 'omit' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The study server answered ${response.status}.`);
  const fields = await response.json();
  // The heat map is a file next to this one.
  if (fields[heatMapKey]) fields[heatMapKey] = `${folder}/${encodeURIComponent(fields[heatMapKey])}`;
  return fields;
}
