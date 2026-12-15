import {
  Router,
  Request,
  Response,
  NextFunction
} from 'express';

import mongoose from 'mongoose';
import multer from 'multer';

import { protect } from '../middleware/auth.middleware';
import { superAdminOnly } from '../middleware/admin.middleware';

import {
  StudentSuccessStory as Story
} from '../models/StudentSuccessStory.model';

const router = Router();

const approved = {
  published: true,
  consentApproved: true
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 1024 * 1024,
    files: 1,
    fields: 10,
    fieldSize: 2048,
    parts: 12,
  }
}).fields([
  { name: 'photo', maxCount: 1 }
]);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const wrap = (
  fn: (req: Request, res: Response) => Promise<void>
) => (
  req: Request,
  res: Response,
  _next: NextFunction
) => {
  void fn(req, res).catch((error: unknown) => {
    if (error instanceof mongoose.Error.ValidationError) {
      res.status(400).json({
        success: false,
        message: 'Invalid story details.'
      });
    } else if (
      error instanceof mongoose.Error.VersionError
    ) {
      res.status(409).json({
        success: false,
        message: 'Story changed. Reload and retry.'
      });
    } else {
      res.status(500).json({
        success: false,
        message: 'Unable to process story.'
      });
    }
  });
};

function image(file: Express.Multer.File) {
  const b = file.buffer;
  let contentType = '';

  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(
      Buffer.from([137,80,78,71,13,10,26,10])
    )
  ) {
    contentType = 'image/png';
  } else if (
    b.length >= 3 &&
    b[0] === 255 &&
    b[1] === 216 &&
    b[2] === 255
  ) {
    contentType = 'image/jpeg';
  } else if (
    b.length >= 12 &&
    b.toString('ascii', 0, 4) === 'RIFF' &&
    b.toString('ascii', 8, 12) === 'WEBP'
  ) {
    contentType = 'image/webp';
  }

  if (!contentType) {
    throw new Error(
      'Use JPEG, PNG or WebP images only.'
    );
  }

  return {
    data: b,
    contentType
  };
}

const fields =
  'name role company course order ' +
  'published consentApproved ' +
  'photo.contentType';

// PUBLIC LOGIN PAGE

router.get('/public', wrap(async (_req, res) => {

  const rows = await Story.find(approved)
    .select(fields)
    .sort({ order: 1, _id: 1 })
    .limit(50)
    .lean();

  res.json({
    success: true,

    data: rows.map(s => ({
      id: String(s._id),
      name: s.name,
      role: s.role,
      company: s.company,
      course: s.course,

      photo: s.photo
        ? `/student-success/public/${s._id}/photo`
        : undefined,
    }))
  });
}));

// IMAGE DELIVERY

const serveImage = (isPublic: boolean) =>
  wrap(async (req, res) => {

    const { id, kind } = req.params;

    if (
      !mongoose.isValidObjectId(id) ||
      kind !== 'photo'
    ) {
      res.sendStatus(404);
      return;
    }

    const story = await Story.findOne({
      _id: id,
      ...(isPublic ? approved : {})
    }).select(`+${kind}.data`);

    const value = story?.photo;

    if (!value?.data) {
      res.sendStatus(404);
      return;
    }

    if (isPublic) {
      res.set(
        'Cross-Origin-Resource-Policy',
        'cross-origin'
      );
    }

    res.set('Content-Type', value.contentType);
    res.send(value.data);
  });

router.get('/public/:id/:kind', serveImage(true));

// ALL ROUTES BELOW REQUIRE SUPER ADMIN ACCESS

router.use(protect, superAdminOnly);

// GET ALL STORIES

router.get('/', wrap(async (_req, res) => {

  const rows = await Story.find()
    .select(fields)
    .sort({ order: 1, _id: 1 })
    .lean();

  res.json({
    success: true,

    data: rows.map(s => ({
      id: String(s._id),
      name: s.name,
      role: s.role,
      company: s.company,
      course: s.course,
      order: s.order,

      consentApproved: s.consentApproved,
      published: s.published,

      hasPhoto: Boolean(s.photo),
    }))
  });
}));

router.get('/:id/image/:kind', serveImage(false));

// HANDLE IMAGE UPLOAD

const readUpload = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  upload(req, res, err => {
    if (err) {
      res.status(400).json({
        success: false,
        message: 'Upload failed. Maximum 1 MB per image.'
      });
      return;
    }

    next();
  });
};

// CREATE AND UPDATE STUDENT STORIES

const saveStory = (editing: boolean) =>
  wrap(async (req, res) => {

    if (
      editing &&
      !mongoose.isValidObjectId(req.params.id)
    ) {
      res.sendStatus(404);
      return;
    }

    const story = editing
      ? await Story.findById(req.params.id)
          .select('+photo.data')
      : new Story();

    if (!story) {
      res.sendStatus(404);
      return;
    }

    const body = req.body ?? {};

    for (const key of [
      'name',
      'role',
      'company',
      'course'
    ] as const) {

      if (
        typeof body[key] !== 'string' ||
        !body[key].trim()
      ) {
        res.status(400).json({
          success: false,
          message: `${key} is required.`
        });
        return;
      }

      story[key] = body[key].trim();
    }

    const order = Number(body.order ?? 0);

    if (
      !Number.isInteger(order) ||
      order < 0 ||
      order > 9999 ||
      !['true', 'false'].includes(body.published) ||
      !['true', 'false'].includes(body.consentApproved)
    ) {
      res.status(400).json({
        success: false,
        message: 'Invalid order or publishing options.'
      });
      return;
    }

    story.order = order;

    story.consentApproved =
      body.consentApproved === 'true';

    story.published =
      body.published === 'true';

    const files = req.files as
      Record<string, Express.Multer.File[]> | undefined;

    try {

      if (files?.photo?.[0]) {
        story.set('photo', image(files.photo[0]));
      }

    } catch (error) {

      res.status(400).json({
        success: false,
        message: (error as Error).message
      });

      return;
    }

    if (
      story.published &&
      (!story.consentApproved || !story.photo)
    ) {
      res.status(400).json({
        success: false,
        message:
          'Consent and a photo are required before publishing.'
      });

      return;
    }

    await story.save();

    res.status(editing ? 200 : 201).json({
      success: true,
      id: String(story._id)
    });
  });

router.post('/', readUpload, saveStory(false));

router.put('/:id', readUpload, saveStory(true));

// DELETE STUDENT SUCCESS STORY ONLY

router.delete('/:id', wrap(async (req, res) => {

  if (!mongoose.isValidObjectId(req.params.id)) {
    res.sendStatus(404);
    return;
  }

  const story = await Story.findByIdAndDelete(
    req.params.id
  );

  if (!story) {
    res.sendStatus(404);
    return;
  }

  res.json({
    success: true
  });
}));

export default router;
