const HTTP_CONFLICT = 409;

/**
 * @brief Uploads files at the same time. A file that cannot be uploaded does not stop the others.
 * @param files - the `File` objects
 * @param options.overwrite - whether existing files are replaced; if they are, a conflict is a
 *   failure, because the name is taken by a folder
 * @param options.uploadFile - function that takes a file and a listener for progress events, and
 *   returns a promise. It rejects with the response of the server, or undefined if there is none
 * @param options.onProgress - called with the overall progress in percent, weighted by file size
 * @return a promise of { existing, failed }: the files that were not uploaded because they exist,
 *   and { file, message } for each one that failed, with the message of the server if there is one
 */
export const uploadFiles = async (files, { overwrite, uploadFile, onProgress }) => {
  const loadedBytes = new Map(files.map(file => [file, 0]));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const existing = [];
  const failed = [];

  await Promise.all(files.map(async (file) => {
    try {
      await uploadFile(file, ({ direction, loaded = 0 }) => {
        if (direction !== 'upload') {
          return;
        }
        loadedBytes.set(file, Math.min(loaded, file.size));
        const sum = [...loadedBytes.values()].reduce((a, b) => a + b, 0);
        onProgress(totalBytes > 0 ? Math.min(100, Math.round((sum / totalBytes) * 100)) : 100);
      });
    } catch (res) {
      const { status, body } = { ...res };
      if (status === HTTP_CONFLICT && !overwrite) {
        existing.push(file);
      } else {
        failed.push({ file, message: (body && body.msg) || '' });
      }
    }
  }));

  // In the order in which they were chosen, not in that of the answers
  const byPosition = (a, b) => files.indexOf(a) - files.indexOf(b);
  return {
    existing: existing.sort(byPosition),
    failed: failed.sort((a, b) => byPosition(a.file, b.file))
  };
};
