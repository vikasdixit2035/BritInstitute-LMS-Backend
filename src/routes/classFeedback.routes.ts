import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { protect, AuthRequest } from '../middleware/auth.middleware';
import { adminOnly } from '../middleware/admin.middleware';
import { ClassFeedback } from '../models/ClassFeedback.model';
import { Batch } from '../models/Batch.model';
import { LiveClass } from '../models/LiveClass.model';
import { feedbackClassFilter, feedbackRoster, verifyFeedbackIdentity } from '../services/classFeedback.service';
const router = Router();
router.use(protect);
// Only sessions actually started and ended after feature activation are eligible.
const enabledAt = new Date(process.env.CLASS_FEEDBACK_FROM || '');
router.get('/me', async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'student') { res.status(403).json({success:false}); return; }
    const student = req.user.id;
    if (Number.isFinite(enabledAt.getTime())) {
      const batches = await Batch.find({students:student,isActive:true}).select('_id');
      const classes = await LiveClass.find({
        batch: { $in: batches.map(batch => batch._id) }, ...feedbackClassFilter(enabledAt),
      }).select('batch instructor topic classNumber scheduledAt startedAt duration');
      if (classes.length) await verifyFeedbackIdentity();
      for (const c of classes) {
        if (!(await feedbackRoster(c, student)).length) continue;
        try { await ClassFeedback.updateOne({liveClass:c._id,student},{$setOnInsert:{batch:c.batch,instructor:c.instructor,topic:c.topic,classNumber:c.classNumber,classDate:c.scheduledAt,duration:c.duration}},{upsert:true,runValidators:true}); }
        catch (e) { if ((e as {code?:number}).code !== 11000) throw e; }
      }
    }
    const feedback = await ClassFeedback.find({student,submittedAt:{$exists:false}}).populate('instructor','name').populate('batch','name').sort({createdAt:-1}).limit(20).lean();
    res.json({success:true,feedback});
  } catch(e) { console.error('Feedback list failed',e); res.status(500).json({success:false,message:'Unable to load feedback'}); }
});
router.post('/:id', async (req: AuthRequest,res: Response) => {
  try {
    if(req.user?.role !== 'student'){res.status(403).json({success:false});return;}
    if(!mongoose.isValidObjectId(req.params.id)){res.status(400).json({success:false});return;}
    const {rating,teacherRating,practicalRating,doubtsRating,paceRating,additional='',difficulties='',suggestions=''}=req.body || {};
    if(![rating,teacherRating,practicalRating,doubtsRating,paceRating].every(v=>Number.isInteger(v)&&v>=1&&v<=5)||typeof additional!=='string'||additional.length>2000||typeof difficulties!=='string'||typeof suggestions!=='string'||difficulties.length>2000||suggestions.length>2000){res.status(400).json({success:false,message:'Invalid feedback'});return;}
    const result=await ClassFeedback.updateOne({_id:req.params.id,student:req.user.id,submittedAt:{$exists:false}},{$set:{rating,teacherRating,practicalRating,doubtsRating,paceRating,additional:additional.trim(),difficulties:difficulties.trim(),suggestions:suggestions.trim(),submittedAt:new Date()}},{runValidators:true});
    if(!result.modifiedCount){res.status(409).json({success:false,message:'Feedback unavailable or already submitted'});return;}
    res.json({success:true});
  }catch(e){console.error('Feedback submit failed',e);res.status(500).json({success:false,message:'Unable to submit feedback'});}
});
router.get('/admin/report',adminOnly,async(req:AuthRequest,res:Response)=>{
  try {
    if(!['admin','superadmin'].includes(req.user?.role || '')){res.status(403).json({success:false});return;}
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
    const today=day(new Date());
    const [all,pending]=await Promise.all([ClassFeedback.find({submittedAt:{$exists:true}}).populate('student','name').populate('instructor','name').populate('batch','name').sort({submittedAt:-1}).lean(),ClassFeedback.countDocuments({submittedAt:{$exists:false}})]);
    const todays=all.filter(i=>i.submittedAt && day(i.submittedAt)===today);
    res.json({success:true,feedback:all,total:all.length,today:todays.length,pending,average:all.length?all.reduce((sum,i)=>sum+(i.teacherRating??i.rating??0),0)/all.length:0});
  }catch(e){console.error('Feedback report failed',e);res.status(500).json({success:false});}
});

router.get('/admin/notifications', adminOnly, async (req: AuthRequest, res: Response) => {
  try {
    if (!['admin', 'superadmin'].includes(req.user?.role || '')) {
      res.status(403).json({ success: false });
      return;
    }

    const since = new Date(String(req.query.since || ''));

    if (!Number.isFinite(since.getTime())) {
      res.status(400).json({ success: false });
      return;
    }

    const filter = {
      submittedAt: { $gt: since },
    };

    const [count, notifications] = await Promise.all([
      ClassFeedback.countDocuments(filter),
      ClassFeedback.find(filter)
        .select('student topic rating teacherRating submittedAt')
        .populate('student', 'name')
        .sort({ submittedAt: -1, _id: -1 })
        .limit(20)
        .lean(),
    ]);

    res.json({ success: true, count, notifications });
  } catch (error) {
    console.error('Feedback notifications failed', error);
    res.status(500).json({ success: false });
  }
});

export default router;