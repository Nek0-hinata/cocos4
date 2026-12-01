import { screenAdapter } from 'pal/screen-adapter';
import { Orientation } from '../../pal/screen-adapter/enum-type';
import * as debugModule from '../../cocos/core/platform/debug';
import { ClearFlagBit, Color, SurfaceTransform } from '../../cocos/gfx';
import { Material } from '../../cocos/asset/assets';
import { Line } from '../../cocos/particle/line';
import { RenderWindow } from '../../cocos/render-scene/core/render-window';
import { Node } from '../../cocos/scene-graph';
import { BlitScreen, BlitScreenMaterial } from '../../cocos/rendering/post-process/components/blit-screen';
import { Bloom } from '../../cocos/rendering/post-process/components/bloom';
import { PostProcess } from '../../cocos/rendering/post-process/components/post-process';
import { BloomPass } from '../../cocos/rendering/post-process/passes/bloom-pass';
import { ForwardPass } from '../../cocos/rendering/post-process/passes/forward-pass';
import { PostProcessBuilder } from '../../cocos/rendering/post-process/post-process-builder';
import { passContext } from '../../cocos/rendering/post-process/utils/pass-context';

describe('2D PostProcess & Dual-Camera Fixes', () => {
    afterEach(() => {
        PostProcess.all.length = 0;
        passContext.postProcess = undefined;
        passContext.isFinalPass = false;
        passContext.isFinalCamera = false;
        jest.restoreAllMocks();
    });

    test('PostProcessBuilder.getCameraPipelineName preserves explicit forward/custom pipelines', () => {
        const builder = new PostProcessBuilder();

        expect(builder.getCameraPipelineName({ pipeline: '', usePostProcess: false } as any)).toBe('default');
        expect(builder.getCameraPipelineName({ pipeline: '', usePostProcess: true } as any)).toBe('forward');
        expect(builder.getCameraPipelineName({ pipeline: 'forward', usePostProcess: false } as any)).toBe('forward');
        expect(builder.getCameraPipelineName({ pipeline: 'forward', usePostProcess: true } as any)).toBe('forward');
        expect(builder.getCameraPipelineName({ pipeline: 'default', usePostProcess: true } as any)).toBe('default');
        expect(builder.getCameraPipelineName({ pipeline: 'unknown', usePostProcess: true } as any)).toBe('forward');
        expect(builder.getCameraPipelineName({ pipeline: 'unknown', usePostProcess: false } as any)).toBe('default');
    });

    test('PostProcessBuilder.setup isolates global PostProcess and resets isFinalPass for overlay UI camera', () => {
        const builder = new PostProcessBuilder();
        const globalPP = { global: true, shadingScale: 0.75 } as unknown as PostProcess;
        PostProcess.all.push(globalPP);

        const observed: Array<{ name: string; postProcess: PostProcess | undefined; isFinalPassAtStart: boolean }> = [];
        jest.spyOn(builder, 'renderCamera').mockImplementation((camera: any) => {
            observed.push({
                name: camera.name,
                postProcess: passContext.postProcess,
                isFinalPassAtStart: passContext.isFinalPass,
            });
            passContext.isFinalPass = true;
        });

        const fakePpl = {
            update: jest.fn(),
            addBuiltinReflectionProbePass: jest.fn(),
        } as any;
        const worldCamera = { name: 'WorldCamera', scene: {}, pipeline: '', usePostProcess: true, postProcess: null } as any;
        const uiCamera = { name: 'UiCamera', scene: {}, pipeline: '', usePostProcess: false, postProcess: null } as any;

        builder.setup([worldCamera, uiCamera], fakePpl);

        expect(observed).toEqual([
            { name: 'WorldCamera', postProcess: globalPP, isFinalPassAtStart: false },
            { name: 'UiCamera', postProcess: undefined, isFinalPassAtStart: false },
        ]);
    });

    test('PassContext.updatePassViewPort floors and clamps fractional portrait dimensions (750x1334)', () => {
        passContext.viewport.x = 1;
        passContext.viewport.y = 3;
        passContext.viewport.width = 750;
        passContext.viewport.height = 1334;
        passContext.updatePassViewPort(0.25, 0.5);
        expect(passContext.passViewport.width).toBe(187);
        expect(passContext.passViewport.height).toBe(333);
        expect(passContext.passViewport.x).toBe(0);
        expect(passContext.passViewport.y).toBe(1);

        passContext.updatePassViewPort(0.0001);
        expect(passContext.passViewport.width).toBe(1);
        expect(passContext.passViewport.height).toBe(1);
    });

    test('ForwardPass preserves camera.clearColor when usePostProcess is true and clears transparent otherwise', () => {
        const pass = new ForwardPass();
        const fakeQueue = { addSceneOfCamera: jest.fn() };
        const fakeRenderPass = { addQueue: jest.fn(() => fakeQueue), addTexture: jest.fn() };
        const fakePpl = {
            containsResource: jest.fn(() => false),
            pipelineSceneData: { isHDR: false, shadows: { enabled: false } },
            getMacroBool: jest.fn(() => false),
        } as any;

        const capturedColors: Color[] = [];
        jest.spyOn(passContext, 'updatePassViewPort').mockReturnValue(passContext);
        jest.spyOn(passContext, 'addRenderPass').mockImplementation(() => {
            capturedColors.push(new Color().copy(passContext.clearColor));
            passContext.pass = fakeRenderPass as any;
            return passContext;
        });
        jest.spyOn(passContext, 'addRasterView').mockReturnValue(passContext);
        jest.spyOn(passContext, 'version').mockReturnValue(passContext);
        jest.spyOn(passContext, 'addSceneLights').mockImplementation(() => {});

        passContext.ppl = fakePpl;

        const worldCamera = {
            usePostProcess: true,
            clearFlag: ClearFlagBit.ALL,
            clearColor: new Color(0.12, 0.08, 0.06, 1),
            clearDepth: 1,
            clearStencil: 0,
            scene: {},
        } as any;
        pass.render(worldCamera, fakePpl);

        const uiCamera = {
            usePostProcess: false,
            clearFlag: ClearFlagBit.DEPTH_STENCIL,
            clearColor: new Color(0.5, 0.5, 0.5, 1),
            clearDepth: 1,
            clearStencil: 0,
            scene: {},
        } as any;
        pass.render(uiCamera, fakePpl);

        expect(capturedColors[0].x).toBeCloseTo(0.12, 4);
        expect(capturedColors[0].y).toBeCloseTo(0.08, 4);
        expect(capturedColors[0].z).toBeCloseTo(0.06, 4);
        expect(capturedColors[0].w).toBeCloseTo(1, 4);

        expect(capturedColors[1].x).toBe(0);
        expect(capturedColors[1].y).toBe(0);
        expect(capturedColors[1].z).toBe(0);
        expect(capturedColors[1].w).toBe(0);
    });

    test('BloomPass registers downsample/upsample layout names matching bloom.effect and clamps iterations', () => {
        const bloomPass = new BloomPass();
        const fakeMat = { setProperty: jest.fn() };
        jest.spyOn(bloomPass, 'material', 'get').mockReturnValue(fakeMat as any);

        const bloomSetting = {
            enableAlphaMask: false,
            useHdrIlluminance: false,
            threshold: 0.72,
            iterations: 2,
            intensity: 1.5,
        } as unknown as Bloom;
        passContext.postProcess = {
            getSetting: jest.fn(() => bloomSetting),
        } as unknown as PostProcess;
        passContext.viewport.x = 0;
        passContext.viewport.y = 0;
        passContext.viewport.width = 750;
        passContext.viewport.height = 1334;
        bloomPass.lastPass = { slotName: () => 'ForwardColor_0' } as any;

        const layoutNames: string[] = [];
        const passIndices: number[] = [];
        jest.spyOn(passContext, 'addRenderPass').mockImplementation((layoutName: string) => {
            layoutNames.push(layoutName);
            return passContext;
        });
        jest.spyOn(passContext, 'setPassInput').mockReturnValue(passContext);
        jest.spyOn(passContext, 'addRasterView').mockReturnValue(passContext);
        jest.spyOn(passContext, 'blitScreen').mockImplementation((idx = 0) => {
            passIndices.push(idx);
            return passContext;
        });
        jest.spyOn(passContext, 'version').mockReturnValue(passContext);

        bloomPass.render({} as any, {} as any);

        expect(layoutNames).toEqual([
            'bloom-prefilter',
            'bloom-downsample0',
            'bloom-downsample1',
            'bloom-upsample0',
            'bloom-upsample1',
            'bloom-combine',
        ]);
        expect(passIndices).toEqual([0, 1, 2, 7, 8, 13]);
    });

    test('BlitScreen exports BlitScreenMaterial and preserves runtime activeMaterials on onLoad', () => {
        const entry = new BlitScreenMaterial();
        const mat = new Material();
        entry.material = mat;
        entry.enable = true;

        const blit = new BlitScreen();
        blit.activeMaterials = [mat];
        blit.onLoad();
        expect(blit.activeMaterials).toEqual([mat]);

        blit.materials = [entry];
        blit.onLoad();
        expect(blit.activeMaterials).toEqual([mat]);
    });

    test('Line.sharedMaterials getter and setter delegate to Renderer descriptor without Babel loose-mode failure', () => {
        const node = new Node('LineTest');
        const line = node.addComponent(Line);
        expect(Array.isArray(line.sharedMaterials)).toBe(true);

        const mat = new Material();
        line.sharedMaterials = [mat];
        expect(line.sharedMaterials).toEqual([mat]);
        node.destroy();
    });

    test('RenderWindow.resize maps Orientation.AUTO and Orientation.LANDSCAPE to SurfaceTransform.IDENTITY without warning', () => {
        const warnSpy = jest.spyOn(debugModule, 'warn').mockImplementation(() => {});
        const orientationSpy = jest.spyOn(screenAdapter, 'orientation', 'get');
        const swapchain = {
            width: 0,
            height: 0,
            resize: jest.fn((w: number, h: number) => {
                swapchain.width = w;
                swapchain.height = h;
            }),
        };

        const renderWindow = new RenderWindow();
        (renderWindow as any)._swapchain = swapchain;

        for (const orientation of [Orientation.AUTO, Orientation.LANDSCAPE]) {
            orientationSpy.mockReturnValue(orientation);
            renderWindow.resize(720, 1280);
        }

        expect(swapchain.resize).toHaveBeenNthCalledWith(1, 720, 1280, SurfaceTransform.IDENTITY);
        expect(swapchain.resize).toHaveBeenNthCalledWith(2, 720, 1280, SurfaceTransform.IDENTITY);
        expect(warnSpy).not.toHaveBeenCalled();
    });
});
