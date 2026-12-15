const { models } = require('../db');
const authz = require('./authzService');
const { PERMISSIONS } = require('../config/permissions');
const { ForbiddenError, NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { uploadToCloudinary, deleteFromCloudinary, extractPublicId } = require('../utils/cloudinaryUpload');
const { readImageInfo } = require('../utils/imageInfo');
const { createAuditLog } = require('../utils/auditContext');

const MAX_BYTES = 5 * 1024 * 1024;
const MIN_SIDE = 256;
const FOLDER = 'pathment/program-pictures';

const MESSAGES = {
  type: 'Choose a PNG or JPG image.',
  size: 'That image is over 5 MB. Please pick a smaller one.',
  small: `This picture is too small. Choose one at least ${MIN_SIDE} × ${MIN_SIDE} px.`,
  failed: 'Could not upload the picture. Your current picture has not changed. Try again.',
};

/**
 * Who may change a program's picture: workspace admins, and the program admin
 * of THIS program. That is `program.manage` held at workspace or program scope;
 * `canInProgram` never counts a clan-scoped grant.
 *
 * Having created the program does not count. A mentor who created one may edit
 * its details (programService.updateProgram) but not its picture.
 */
const canEdit = (user, programId) => authz.canInProgram(user, PERMISSIONS.PROGRAM_MANAGE, programId);

async function editableProgram(programId, user) {
  const program = await models.Program.findByPk(programId);
  if (!program) throw new NotFoundError('Program not found');
  if (!(await canEdit(user, programId))) {
    throw new ForbiddenError('Only workspace admins and this program’s admins can change its picture');
  }
  return program;
}

function assertPicture(file) {
  const info = file && readImageInfo(file.buffer);
  if (!info) throw new ValidationError(MESSAGES.type);
  if (file.buffer.length > MAX_BYTES) throw new ValidationError(MESSAGES.size);
  if (info.width < MIN_SIDE || info.height < MIN_SIDE) throw new ValidationError(MESSAGES.small);
}

/** Best effort: a file left behind in storage must never fail the request. */
function discard(url) {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes(`/${FOLDER}/`)) return;
  deleteFromCloudinary(extractPublicId(url), 'image').catch(() => {});
}

const audit = (user, program, action) => createAuditLog({
  userId: user.id, action, entityType: 'Program', entityId: program.id, newValues: { name: program.name },
});

/**
 * Deliberately not part of programService.updateProgram: that tells every
 * active mentee "Program updated", by email too, and a new picture is not news.
 */
async function setPicture(programId, user, file) {
  const program = await editableProgram(programId, user);
  assertPicture(file);

  const previous = program.pictureUrl;
  let url;
  try {
    const result = await uploadToCloudinary(file.buffer, FOLDER, 'image');
    url = result.secure_url || result.url;
  } catch (error) {
    console.error('Program picture upload failed:', error.message);
  }
  if (!url) throw new ValidationError(MESSAGES.failed);

  try {
    await program.update({ pictureUrl: url });
  } catch (error) {
    discard(url);
    throw error;
  }
  discard(previous);
  await audit(user, program, 'PROGRAM_PICTURE_UPDATED');
  return { pictureUrl: url };
}

async function removePicture(programId, user) {
  const program = await editableProgram(programId, user);
  const previous = program.pictureUrl;
  if (previous) {
    await program.update({ pictureUrl: null });
    discard(previous);
    await audit(user, program, 'PROGRAM_PICTURE_REMOVED');
  }
  return { pictureUrl: null };
}

module.exports = { canEdit, editableProgram, setPicture, removePicture, MAX_BYTES, MIN_SIDE, MESSAGES };
