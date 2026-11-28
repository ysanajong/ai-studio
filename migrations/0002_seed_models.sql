-- Model catalogue. `endpoint` selects which RunPod endpoint runs it (RUNPOD_ENDPOINT_IMAGE / RUNPOD_ENDPOINT_VIDEO).
-- Add more rows to grow the hub; the GPU worker must have a matching entry in gpu-worker/src/models.py.
INSERT INTO models (id,name,author,kind,tasks,description,license,hf_repo,tags,endpoint,cost,default_params,limits,sort_order,created_at) VALUES
('flux-schnell','FLUX.1 [schnell]','Black Forest Labs','image','["txt2img"]',
 'Fast 12B rectified-flow transformer. Excellent prompt following and typography in just 4 steps.',
 'Apache-2.0','black-forest-labs/FLUX.1-schnell','["photoreal","fast","text-rendering"]','image',2,
 '{"width":1024,"height":1024,"steps":4,"guidance":0}',
 '{"maxWidth":1536,"maxHeight":1536,"maxSteps":8,"maxImages":4}',10,unixepoch()*1000),

('sdxl','Stable Diffusion XL','Stability AI','image','["txt2img","img2img"]',
 'The versatile open workhorse. Huge style range, supports negative prompts and image-to-image.',
 'CreativeML Open RAIL++-M','stabilityai/stable-diffusion-xl-base-1.0','["versatile","art","img2img"]','image',1,
 '{"width":1024,"height":1024,"steps":30,"guidance":6.5,"strength":0.6}',
 '{"maxWidth":1536,"maxHeight":1536,"maxSteps":60,"maxImages":4}',20,unixepoch()*1000),

('wan-2.1-t2v-1.3b','Wan 2.1 T2V 1.3B','Wan-AI','video','["txt2vid"]',
 'Lightweight text-to-video model producing coherent 480p clips. Runs on a single 24GB GPU.',
 'Apache-2.0','Wan-AI/Wan2.1-T2V-1.3B-Diffusers','["video","480p","motion"]','video',12,
 '{"width":832,"height":480,"steps":30,"guidance":5,"frames":81,"fps":16}',
 '{"maxWidth":832,"maxHeight":832,"maxSteps":50,"maxFrames":81}',30,unixepoch()*1000),

('ltx-video','LTX-Video','Lightricks','video','["txt2vid","img2vid"]',
 'Real-time-class DiT video model. Animate a still image or generate from text at 24fps.',
 'LTX-Video Open Weights','Lightricks/LTX-Video','["video","img2vid","fast"]','video',10,
 '{"width":768,"height":512,"steps":40,"guidance":3,"frames":97,"fps":24}',
 '{"maxWidth":1216,"maxHeight":1216,"maxSteps":60,"maxFrames":161}',40,unixepoch()*1000);
