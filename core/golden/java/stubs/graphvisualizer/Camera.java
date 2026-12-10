package graphvisualizer;

import SwingElements.Base;

/** Headless stand-in: picture saving is off in the golden runs. */
public class Camera {
    private boolean pictureTaken = false;
    Camera(Base in) { }
    void takePicture() { }
    boolean isPictureTaken() { return pictureTaken; }
    void setPictureTaken(boolean in) { pictureTaken = in; }
}
