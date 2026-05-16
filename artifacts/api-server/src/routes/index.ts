import { Router, type IRouter } from "express";
import healthRouter from "./health";
import photosRouter from "./photos";
import searchRouter from "./search";

const router: IRouter = Router();

router.use(healthRouter);
router.use(photosRouter);
router.use(searchRouter);

export default router;
