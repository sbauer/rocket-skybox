// Shows the app's version in the element, or why it could not be read.
export async function showVersion(element, getVersion) {
  try {
    element.textContent = `Version ${await getVersion()}`;
  } catch (error) {
    element.textContent = `The version could not be read: ${error}`;
  }
}
